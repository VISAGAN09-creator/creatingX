const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const test = require('node:test');

// dotenv.config() reads the process working directory. Keep these mock-only
// tests away from the developer's root .env and real payment/email credentials.
const originalCwd = process.cwd();
process.chdir(os.tmpdir());
const { app, deletePendingOrder, deleteProductionOrder, reconcileRazorpayOrders, recoverRazorpayOrder, sendOrderConfirmationEmail, sendOutForDeliveryEmail, transitionOrderFulfillment, createRazorpayPaidOrder, verifyRazorpayPaymentRequest, handleRazorpayWebhookRequest } = require('../server.cjs');
process.chdir(originalCwd);

function fakeDatabase() {
  const documents = new Map();
  let transactionQueue = Promise.resolve();
  const snapshot = (ref) => ({
    exists: documents.has(ref.path),
    data: () => structuredClone(documents.get(ref.path)),
    ref,
  });
  const reference = (collection, id) => ({
    id,
    path: `${collection}/${id}`,
    get() { return Promise.resolve(snapshot(this)); },
    set(value, options) {
      documents.set(this.path, options?.merge
        ? { ...(documents.get(this.path) || {}), ...structuredClone(value) }
        : structuredClone(value));
      return Promise.resolve();
    },
    update(value) {
      documents.set(this.path, { ...(documents.get(this.path) || {}), ...structuredClone(value) });
      return Promise.resolve();
    },
    delete() { documents.delete(this.path); return Promise.resolve(); },
  });
  return {
    collection: name => {
      let after = '', limit = Infinity;
      const filters = [];
      return {
        doc: id => reference(name, id),
        orderBy() { return this; },
        startAfter(id) { after = id; return this; },
        limit(count) { limit = count; return this; },
        where(field, op, value) {
          filters.push({ field, op, value });
          return this;
        },
        async get() {
          const docs = [...documents.keys()].sort().filter(key => key.startsWith(name + '/'))
            .map(key => key.slice(name.length + 1)).filter(id => id > after)
            .filter(id => filters.every(({ field, op, value }) => {
              const actual = field.split('.').reduce((record, key) => record?.[key], documents.get(name + '/' + id));
              return op === '<=' ? actual <= value : op === '==' ? actual === value : false;
            }))
            .slice(0, limit).map(id => ({ id, ...snapshot(reference(name, id)) }));
          return { docs, size: docs.length };
        },
      };
    },
    seed: (collection, id, value) => documents.set(`${collection}/${id}`, structuredClone(value)),
    read: (collection, id) => documents.get(`${collection}/${id}`),
    count: (collection) => [...documents.keys()].filter((key) => key.startsWith(`${collection}/`)).length,
    runTransaction(callback) {
      const run = transactionQueue.then(async () => {
        const writes = [];
        const transaction = {
          get: async (ref) => snapshot(ref),
          set: (ref, value, options) => writes.push(() => {
            documents.set(ref.path, options?.merge
              ? { ...(documents.get(ref.path) || {}), ...structuredClone(value) }
              : structuredClone(value));
          }),
          delete: ref => writes.push(() => documents.delete(ref.path)),
          update: (ref, value) => writes.push(() => {
            documents.set(ref.path, { ...(documents.get(ref.path) || {}), ...structuredClone(value) });
          }),
          create: (ref, value) => writes.push(() => {
            if (documents.has(ref.path)) throw new Error('Document already exists.');
            documents.set(ref.path, structuredClone(value));
          }),
        };
        const result = await callback(transaction);
        writes.forEach((write) => write());
        return result;
      });
      transactionQueue = run.catch(() => {});
      return run;
    },
  };
}

function pendingOrder(orderId) {
  return {
    razorpayOrderId: orderId,
    items: [{
      productId: 'products-tee-M', firestoreDocId: 'tee', collectionName: 'products',
      selectedSize: 'M', name: 'Dummy tee', price: 100, quantity: 1, lineTotal: 100, image: '',
    }],
    totalAmount: 100, taxAmount: 0, shippingAmount: 0,
    customer: { name: 'Dummy Customer', email: 'dummy@example.invalid', phone: '9999999999' },
    shipping: { country: 'IN', doorNo: '1', city: 'Delhi', state: 'Delhi', pinCode: '110001', addressLine1: 'Dummy address' },
    status: 'pending',
  };
}

test('webhook alone preserves customer UID and variants, with duplicate delivery idempotency', async () => {
  const database = fakeDatabase();
  database.seed('pendingOrders', 'order_customer', { ...pendingOrder('order_customer'), customerUid: 'customer-one' });
  database.seed('products', 'tee', { sizes: { M: 2 } });
  const dependencies = { database, paymentGateway: webhookGateway(),
    finalize: (id, verification, source) => createRazorpayPaidOrder(id, verification, source, { database, sendConfirmation: async () => {} }) };
  for (let i = 0; i < 2; i++) {
    const res = response();
    await handleRazorpayWebhookRequest(capturedWebhook('order_customer'), res, dependencies);
    assert.equal(res.code, 200);
  }
  const order = database.read('orders', 'order_customer');
  assert.equal(order.customerUid, 'customer-one');
  assert.equal(order.items[0].size, 'M');
  assert.equal(database.count('orders'), 1);
  assert.equal(database.read('products', 'tee').sizes.M, 1);
});

function capturedPayment(orderId) {
  return {
    verified: true, gatewayOrderId: orderId, gatewayPaymentId: `pay_${orderId}`,
    orderAmount: 100, orderCurrency: 'INR', paymentStatus: 'captured',
  };
}

function response() {
  return {
    code: 200,
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('verified paid-order retries send once after configuration repair and skip ambiguous failures', async t => {
  const id = 'order_email';
  const database = fakeDatabase();
  const order = {status: 'paid', pricing: {total: 100}, items: [], customer: {email: 'dummy@example.invalid'},
    payment: {gateway: 'razorpay', razorpayOrderId: id, razorpayPaymentId: 'pay_' + id},
    emailDelivery: {status: 'failed', reason: 'smtp_not_configured'}};
  database.seed('orders', id, order);
  let deliveries = 0;
  t.mock.method(require('nodemailer'), 'createTransport', () => ({sendMail: async () => ({messageId: String(++deliveries)})}));
  const previous = [process.env.GMAIL_USER, process.env.GMAIL_APP_PASSWORD];
  try {
    process.env.GMAIL_USER = 'dummy@example.invalid';
    process.env.GMAIL_APP_PASSWORD = 'fixture';
    const verify = () => verifyRazorpayPaymentRequest({body: {orderId: id, payment: {}}}, response(), {
      database, paymentGateway: {verifyPayment: async () => capturedPayment(id)},
    });
    await verify();
    await verify();
    assert.equal(database.read('orders', id).emailDelivery.status, 'sent');
    database.seed('orders', id, {...order, emailDelivery: {status: 'failed', reason: 'smtp_delivery_failed'}});
    await verify();
    assert.equal(deliveries, 1);
  } finally {
    ['GMAIL_USER','GMAIL_APP_PASSWORD'].forEach((key, i) => {
      if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i];
    });
  }
});

function capturedWebhook(orderId, eventId = `evt_${orderId}`, validSignature = true, eventType = 'payment.captured') {
  const body = Buffer.from(JSON.stringify({
    event: eventType,
    payload: { payment: { entity: { id: `pay_${orderId}`, order_id: orderId } } },
  }));
  const signature = crypto.createHmac('sha256', 'dummy_webhook_secret').update(body).digest('hex');
  return {
    body,
    get: (header) => header === 'x-razorpay-signature'
      ? (validSignature ? signature : 'invalid')
      : header === 'x-razorpay-event-id' ? eventId : undefined,
  };
}

function webhookGateway() {
  return {
    verifyWebhookSignature: (body, signature) => {
      if (!Buffer.isBuffer(body) || typeof signature !== 'string') return false;
      const expected = crypto.createHmac('sha256', 'dummy_webhook_secret').update(body).digest('hex');
      return signature.length === expected.length
        && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
    },
    verifyWebhookPayment: async ({ orderId }) => capturedPayment(orderId),
  };
}

test('Functions pre-parsed JSON uses the same preserved bytes for signature and decoding', async () => {
  const database = fakeDatabase();
  const id = 'order_wrapped';
  database.seed('pendingOrders', id, pendingOrder(id));
  const req = capturedWebhook(id, 'evt_wrapped', true, 'payment.failed');
  req.rawBody = req.body;
  req.body = {};
  const res = response();
  await handleRazorpayWebhookRequest(req, res, { database, paymentGateway: webhookGateway() });
  assert.equal(res.code, 200);
  assert.equal(database.read('pendingOrders', id).status, 'pending');
});

test('an archived payment cannot allocate stock from stale pending context', async () => {
  const database = fakeDatabase();
  const id = 'order_archived';
  database.seed('pendingOrders', id, pendingOrder(id));
  database.seed('deletedPaymentOrders', id, { deleted: true });
  database.seed('products', 'tee', { sizes: { M: 3 } });
  await assert.rejects(createRazorpayPaidOrder(id, capturedPayment(id), 'webhook', { database }), {statusCode: 409});
  assert.equal(database.count('orders'), 0);
  assert.equal(database.read('products', 'tee').sizes.M, 3);
});

test('two captured checkouts for the last item create one order and retain a paid review record', async () => {
  const database = fakeDatabase();
  database.seed('products', 'tee', { name: 'Dummy tee', sizes: { M: 1 } });
  database.seed('pendingOrders', 'order_a', pendingOrder('order_a'));
  database.seed('pendingOrders', 'order_b', pendingOrder('order_b'));
  const sent = [];
  const dependencies = { database, sendConfirmation: async (orderId) => { sent.push(orderId); } };

  const outcomes = await Promise.allSettled([
    createRazorpayPaidOrder('order_a', capturedPayment('order_a'), 'webhook', dependencies),
    createRazorpayPaidOrder('order_b', capturedPayment('order_b'), 'webhook', dependencies),
  ]);

  assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1);
  assert.equal(outcomes.find((outcome) => outcome.status === 'rejected').reason.code, 'captured-inventory-conflict');
  assert.equal(database.count('orders'), 1);
  assert.equal(database.count('orders_production'), 1);
  assert.equal(database.read('products', 'tee').sizes.M, 0);
  assert.deepEqual(sent, ['order_a']);

  const review = database.read('pendingOrders', 'order_b');
  assert.equal(review.status, 'captured_inventory_conflict');
  assert.equal(review.paymentStatus, 'captured');
  assert.equal(review.customer.email, 'dummy@example.invalid');
  assert.equal(review.totalAmount, 100);
  assert.deepEqual(review.capturedPaymentIds, ['pay_order_b']);
  assert.equal(review.paymentException.razorpayOrderId, 'order_b');
  assert.equal(database.read('orders', 'order_b'), undefined);

  await assert.rejects(
    createRazorpayPaidOrder('order_b', capturedPayment('order_b'), 'webhook', dependencies),
    { code: 'captured-inventory-conflict' },
  );
  assert.deepEqual(database.read('pendingOrders', 'order_b').capturedPaymentIds, ['pay_order_b']);
  assert.equal(database.read('products', 'tee').sizes.M, 0);
  assert.deepEqual(sent, ['order_a']);
});

test('a known paid order ID alone or a mismatched callback never discloses customer details', async () => {
  const database = fakeDatabase();
  database.seed('orders', 'order_paid', {
    status: 'paid', pricing: { total: 100 },
    customer: { email: 'private@example.invalid' }, items: [{ name: 'Dummy tee' }],
    payment: { gateway: 'razorpay', razorpayOrderId: 'order_paid', razorpayPaymentId: 'pay_paid' },
  });
  const paymentGateway = {
    verifyPayment: async ({ orderId, paymentData }) => ({
      verified: paymentData.razorpay_signature === 'valid',
      gatewayOrderId: orderId,
      gatewayPaymentId: paymentData.razorpay_payment_id,
      orderAmount: 100, orderCurrency: 'INR', paymentStatus: 'captured',
    }),
  };

  const idOnly = response();
  await verifyRazorpayPaymentRequest({ body: { orderId: 'order_paid' } }, idOnly, { database, paymentGateway });
  assert.equal(idOnly.code, 400);
  assert.doesNotMatch(JSON.stringify(idOnly.body), /private@example\.invalid/);

  for (const payment of [
    { razorpay_signature: 'invalid', razorpay_payment_id: 'pay_paid' },
    { razorpay_signature: 'valid', razorpay_payment_id: 'pay_other' },
  ]) {
    const rejected = response();
    await verifyRazorpayPaymentRequest({ body: { orderId: 'order_paid', payment } }, rejected, { database, paymentGateway });
    assert.equal(rejected.code, 401);
    assert.doesNotMatch(JSON.stringify(rejected.body), /private@example\.invalid/);
  }

  const verified = response();
  await verifyRazorpayPaymentRequest({ body: { orderId: 'order_paid', payment: { razorpay_signature: 'valid', razorpay_payment_id: 'pay_paid' } } }, verified, { database, paymentGateway });
  assert.equal(verified.code, 200);
  assert.equal(verified.body.order.customer.email, 'private@example.invalid');
  assert.equal(database.count('orders'), 1);
});

test('an additional captured payment cannot claim another payment\'s existing order', async () => {
  const database = fakeDatabase();
  database.seed('orders', 'order_paid', {
    status: 'paid', pricing: { total: 100 },
    customer: { email: 'private@example.invalid' },
    payment: { gateway: 'razorpay', razorpayOrderId: 'order_paid', razorpayPaymentId: 'pay_original' },
  });
  database.seed('pendingOrders', 'order_paid', pendingOrder('order_paid'));
  await assert.rejects(
    createRazorpayPaidOrder('order_paid', capturedPayment('order_paid'), 'checkout', { database }),
    { statusCode: 409 },
  );
  assert.equal(database.read('orders', 'order_paid').payment.razorpayPaymentId, 'pay_original');
});

test('concurrent different payments for one order cannot claim the same paid result', async () => {
  const database = fakeDatabase();
  database.seed('products', 'tee', { name: 'Dummy tee', sizes: { M: 1 } });
  database.seed('pendingOrders', 'order_same', pendingOrder('order_same'));
  const sent = [];
  const dependencies = { database, sendConfirmation: async (id) => { sent.push(id); } };
  const outcomes = await Promise.allSettled([
    createRazorpayPaidOrder('order_same', capturedPayment('order_same'), 'checkout', dependencies),
    createRazorpayPaidOrder('order_same', { ...capturedPayment('order_same'), gatewayPaymentId: 'pay_other' }, 'checkout', dependencies),
  ]);
  assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1);
  assert.equal(outcomes.find((outcome) => outcome.status === 'rejected').reason.statusCode, 409);
  assert.equal(database.count('orders'), 1);
  assert.equal(database.read('products', 'tee').sizes.M, 0);
  assert.deepEqual(sent, ['order_same']);
});

test('an unverified payment never creates a paid order', async () => {
  const database = fakeDatabase();
  database.seed('pendingOrders', 'order_pending', pendingOrder('order_pending'));
  const rejected = response();
  await verifyRazorpayPaymentRequest(
    { body: { orderId: 'order_pending', payment: { razorpay_signature: 'invalid' } } },
    rejected,
    { database, paymentGateway: { verifyPayment: async () => ({ verified: false, paymentStatus: 'signature_invalid' }) } },
  );
  assert.equal(rejected.code, 200);
  assert.equal(rejected.body.success, false);
  assert.equal(database.count('orders'), 0);
});

test('captured stock exception reports review without suggesting another payment', async () => {
  const database = fakeDatabase();
  database.seed('pendingOrders', 'order_review', {
    ...pendingOrder('order_review'),
    status: 'captured_inventory_conflict',
    paymentException: { reason: 'inventory-insufficient', razorpayPaymentId: 'pay_order_review' },
  });
  const res = response();
  await verifyRazorpayPaymentRequest(
    { body: { orderId: 'order_review', payment: { razorpay_signature: 'valid' } } }, res,
    { database, paymentGateway: { verifyPayment: async () => capturedPayment('order_review') } },
  );
  assert.equal(res.code, 409);
  assert.equal(res.body.paymentStatus, 'captured');
  assert.equal(res.body.orderStatus, 'requires_review');
  assert.match(res.body.message, /Do not pay again/);
  assert.equal(database.count('orders'), 0);

  const unverified = response();
  await verifyRazorpayPaymentRequest(
    { body: { orderId: 'order_review', payment: { razorpay_signature: 'invalid' } } }, unverified,
    { database, paymentGateway: { verifyPayment: async () => ({ verified: false, paymentStatus: 'failed' }) } },
  );
  assert.equal(unverified.code, 200);
  assert.equal(database.read('pendingOrders', 'order_review').paymentStatus, 'captured');
});

test('captured webhook rejects invalid signature before any mutation', async () => {
  const database = fakeDatabase();
  database.seed('pendingOrders', 'order_invalid', pendingOrder('order_invalid'));
  const res = response();
  await handleRazorpayWebhookRequest(capturedWebhook('order_invalid', 'evt_invalid', false), res, {
    database, paymentGateway: webhookGateway(),
  });
  assert.equal(res.code, 401);
  assert.equal(database.count('paymentWebhookEvents'), 0);
  assert.equal(database.count('orders'), 0);
  assert.equal(database.read('pendingOrders', 'order_invalid').status, 'pending');
});

test('webhook for another brand is acknowledged without Firestore writes', async () => {
  const database = fakeDatabase();
  const id = 'order_other_brand';
  const pending = pendingOrder(id);
  database.seed('pendingOrders', id, pending);
  database.seed('products', 'tee', { name: 'Dummy tee', sizes: { M: 1 } });
  const paymentGateway = webhookGateway();
  paymentGateway.getOrderBrand = async () => 'metalflux';
  let verified = false;
  paymentGateway.verifyWebhookPayment = async () => { verified = true; return capturedPayment(id); };
  const res = response();

  await handleRazorpayWebhookRequest(capturedWebhook(id), res, { database, paymentGateway });

  assert.equal(res.code, 200);
  assert.deepEqual(database.read('pendingOrders', id), pending);
  assert.equal(database.count('paymentWebhookEvents'), 0);
  assert.equal(database.count('orders'), 0);
  assert.equal(database.read('products', 'tee').sizes.M, 1);
  assert.equal(verified, false);
});

test('legacy webhook order without a brand note is still finalized', async () => {
  const database = fakeDatabase();
  const id = 'order_legacy_brand';
  database.seed('products', 'tee', { name: 'Dummy tee', sizes: { M: 1 } });
  database.seed('pendingOrders', id, pendingOrder(id));
  const paymentGateway = webhookGateway();
  paymentGateway.getOrderBrand = async () => undefined;
  const res = response();

  await handleRazorpayWebhookRequest(capturedWebhook(id), res, {
    database,
    paymentGateway,
    finalize: (orderId, verification, source) => createRazorpayPaidOrder(orderId, verification, source, {
      database, sendConfirmation: async () => {},
    }),
  });

  assert.equal(res.code, 200);
  assert.equal(database.read('orders', id).status, 'paid');
  assert.equal(database.read('products', 'tee').sizes.M, 0);
});

test('captured webhook finalizes once and duplicate delivery does not repeat stock or email', async () => {
  const database = fakeDatabase();
  database.seed('products', 'tee', { name: 'Dummy tee', sizes: { M: 1 } });
  database.seed('pendingOrders', 'order_webhook', pendingOrder('order_webhook'));
  const sent = [];
  const dependencies = {
    database,
    paymentGateway: webhookGateway(),
    finalize: (orderId, verification, source) => createRazorpayPaidOrder(orderId, verification, source, {
      database, sendConfirmation: async (id) => { sent.push(id); },
    }),
  };
  const request = capturedWebhook('order_webhook');
  const first = response();
  await handleRazorpayWebhookRequest(request, first, dependencies);
  assert.equal(first.code, 200);
  assert.equal(database.read('orders', 'order_webhook').status, 'paid');
  assert.equal(database.read('products', 'tee').sizes.M, 0);
  assert.deepEqual(sent, ['order_webhook']);

  const browserReturn = response();
  await verifyRazorpayPaymentRequest(
    { body: { orderId: 'order_webhook', payment: { razorpay_signature: 'valid', razorpay_payment_id: 'pay_order_webhook' } } },
    browserReturn,
    { database, paymentGateway: { verifyPayment: async () => capturedPayment('order_webhook') } },
  );
  assert.equal(browserReturn.code, 200);
  assert.equal(browserReturn.body.paymentStatus, 'paid');
  assert.equal(browserReturn.body.order.customer.email, 'dummy@example.invalid');
  assert.deepEqual(sent, ['order_webhook']);

  const lateFailure = response();
  await handleRazorpayWebhookRequest(capturedWebhook('order_webhook', 'evt_late_failure_paid', true, 'payment.failed'), lateFailure, dependencies);
  assert.equal(lateFailure.code, 200);
  assert.equal(database.read('pendingOrders', 'order_webhook'), undefined);
  assert.equal(database.read('orders', 'order_webhook').status, 'paid');

  const duplicate = response();
  await handleRazorpayWebhookRequest(request, duplicate, dependencies);
  assert.equal(duplicate.code, 200);
  assert.match(duplicate.body.message, /Already processed/);
  assert.equal(database.count('orders'), 1);
  assert.equal(database.read('products', 'tee').sizes.M, 0);
  assert.deepEqual(sent, ['order_webhook']);
});

test('captured webhook records depleted stock for manual review and acknowledges repeats', async () => {
  const database = fakeDatabase();
  database.seed('products', 'tee', { name: 'Dummy tee', sizes: { M: 0 } });
  database.seed('pendingOrders', 'order_depleted', pendingOrder('order_depleted'));
  let sends = 0;
  const dependencies = {
    database,
    paymentGateway: webhookGateway(),
    finalize: (orderId, verification, source) => createRazorpayPaidOrder(orderId, verification, source, {
      database, sendConfirmation: async () => { sends += 1; },
    }),
  };
  const request = capturedWebhook('order_depleted');
  const first = response();
  await handleRazorpayWebhookRequest(request, first, dependencies);
  assert.equal(first.code, 200);
  assert.match(first.body.message, /manual review/);
  assert.equal(database.read('pendingOrders', 'order_depleted').paymentStatus, 'captured');
  assert.equal(database.count('orders'), 0);
  assert.equal(sends, 0);

  const duplicate = response();
  await handleRazorpayWebhookRequest(request, duplicate, dependencies);
  assert.equal(duplicate.code, 200);
  assert.match(duplicate.body.message, /Already processed/);
  assert.equal(database.count('orders'), 0);
  assert.equal(sends, 0);

  const delayedFailure = response();
  await handleRazorpayWebhookRequest(capturedWebhook('order_depleted', 'evt_late_failure', true, 'payment.failed'), delayedFailure, dependencies);
  assert.equal(delayedFailure.code, 200);
  assert.equal(database.read('pendingOrders', 'order_depleted').status, 'captured_inventory_conflict');
  assert.equal(database.read('pendingOrders', 'order_depleted').paymentStatus, 'captured');
});

test('captured webhook with 200 paise cannot finalize a persisted 6100 paise checkout', async () => {
  const database = fakeDatabase();
  const pending = pendingOrder('order_amount');
  pending.items[0].price = 1;
  pending.items[0].lineTotal = 1;
  pending.totalAmount = 61;
  pending.shippingAmount = 60;
  database.seed('pendingOrders', 'order_amount', pending);
  database.seed('products', 'tee', { sizes: { M: 1 } });
  const res = response();
  const paymentGateway = webhookGateway();
  paymentGateway.verifyWebhookPayment = async () => ({ ...capturedPayment('order_amount'), orderAmount: 2 });
  await handleRazorpayWebhookRequest(capturedWebhook('order_amount'), res, {
    database, paymentGateway,
    finalize: (id, verification, source) => createRazorpayPaidOrder(id, verification, source, {
      database, sendConfirmation: async () => assert.fail('Unverified amount must not email'),
    }),
  });
  assert.equal(res.code, 500);
  assert.equal(database.read('pendingOrders', 'order_amount').recoveryIssue, 'amount_mismatch');
  assert.equal(database.count('orders'), 0);
  assert.equal(database.read('products', 'tee').sizes.M, 1);
});

test('failed webhook preserves the pending checkout', async () => {
  const database = fakeDatabase();
  database.seed('pendingOrders', 'order_failed', pendingOrder('order_failed'));
  const res = response();
  await handleRazorpayWebhookRequest(capturedWebhook('order_failed', 'evt_failure', true, 'payment.failed'), res, {
    database, paymentGateway: webhookGateway(),
  });
  assert.equal(res.code, 200);
  assert.deepEqual(database.read('pendingOrders', 'order_failed'), pendingOrder('order_failed'));
  assert.equal(database.count('orders'), 0);
});


for (const source of ['admin', 'scheduled']) {
  test(`concurrent ${source} recovery and capture webhook commit one checkout and one email`, async () => {
    const id = 'order_race';
    const database = fakeDatabase();
    const checkout = { ...pendingOrder(id), createdAt: '2020-01-01T10:00:00Z' };
    database.seed('pendingOrders', id, checkout);
    database.seed('products', 'tee', { sizes: { M: 2 } });
    let sent = 0;
    const transporter = { sendMail: async () => ({ messageId: String(++sent) }) };
    const options = { database, paymentGateway: webhookGateway(),
      sendConfirmation: (key, order) => sendOrderConfirmationEmail(key, order, { db: database, transporter }) };
    const res = response();
    const [result] = await Promise.all([recoverRazorpayOrder(id, source, options),
      handleRazorpayWebhookRequest(capturedWebhook(id), res, options)]);
    assert.equal(res.code, 200);
    assert.ok(['created', 'already_paid'].includes(result.outcome));
    assert.equal(database.count('orders'), 1);
    assert.equal(database.count('orders_production'), 1);
    assert.equal(database.read('orders', id).createdAt, checkout.createdAt);
    assert.equal(database.read('products', 'tee').sizes.M, 1);
    assert.equal(database.read('pendingOrders', id), undefined);
    assert.equal(sent, 1);

    database.seed('pendingOrders', id, checkout);
    await recoverRazorpayOrder(id, 'admin', options);
    assert.equal(database.read('pendingOrders', id), undefined);
    assert.equal(sent, 1);
    database.seed('pendingOrders', id, checkout);
    await database.collection('orders_production').doc(id).delete();
    await assert.rejects(recoverRazorpayOrder(id, 'admin', options));
    assert.deepEqual(database.read('pendingOrders', id), checkout);
  });
}

test('scheduler pages through older unpaid records, takes an exclusive lease and recovers a later capture', async () => {
  const database = fakeDatabase();
  const calls = [];
  for (let n = 0; n < 12; n++) {
    const id = 'order_' + String(n).padStart(2, '0');
    database.seed('pendingOrders', id, { ...pendingOrder(id), createdAt: '2020-01-01' });
  }
  database.seed('products', 'tee', { sizes: { M: 1 } });
  const options = { paymentGateway: { async verifyWebhookPayment({orderId}) {
    calls.push(orderId);
    return orderId === 'order_11' ? capturedPayment(orderId) : { verified: false, paymentStatus: 'authorized' };
  } }, sendConfirmation: async (id, order) => sendOrderConfirmationEmail(id, order, { db: database,
    transporter: { sendMail: async () => ({ messageId: 'fixture' }) } }) };
  await Promise.all([reconcileRazorpayOrders(database, options), reconcileRazorpayOrders(database, options)]);
  assert.equal(calls.length, 10);
  await reconcileRazorpayOrders(database, options);
  assert.equal(new Set(calls).size, 12);
  assert.equal(database.count('pendingOrders'), 11);
  assert.equal(database.read('orders', 'order_11').createdAt, '2020-01-01');
  assert.equal(database.read('_config', 'paymentRecovery').cursor, '');
});

test('scheduler skips a locally pending order whose Razorpay notes name another brand', async () => {
  const database = fakeDatabase();
  const id = 'order_scheduled_other_brand';
  const pending = pendingOrder(id);
  database.seed('pendingOrders', id, pending);
  const paymentGateway = {
    getOrderBrand: async () => 'metalflux',
    verifyWebhookPayment: async () => { throw new Error('must not verify a foreign order'); },
  };

  await reconcileRazorpayOrders(database, { paymentGateway });

  assert.deepEqual(database.read('pendingOrders', id), pending);
  assert.equal(database.read('orders', id), undefined);
});

test('timeout leaves checkout untouched and a later webhook retry finalizes it', async () => {
  const id = 'order_timeout';
  const database = fakeDatabase();
  database.seed('pendingOrders', id, pendingOrder(id));
  database.seed('products', 'tee', { sizes: { M: 1 } });
  const paymentGateway = webhookGateway();
  const options = { database, paymentGateway, sendConfirmation: async () => ({ status: 'sent' }) };
  paymentGateway.verifyWebhookPayment = async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); };
  const first = response();
  await handleRazorpayWebhookRequest(capturedWebhook(id), first, options);
  assert.ok(first.code >= 500);
  assert.deepEqual(database.read('pendingOrders', id), pendingOrder(id));
  for (const status of ['failed', 'authorized', 'unknown']) {
    paymentGateway.verifyWebhookPayment = async () => ({ verified: false, paymentStatus: status });
    assert.equal((await recoverRazorpayOrder(id, 'admin', options)).outcome, 'unconfirmed');
    assert.deepEqual(database.read('pendingOrders', id), pendingOrder(id));
  }
  options.paymentGateway = webhookGateway();
  const retry = response();
  await handleRazorpayWebhookRequest(capturedWebhook(id), retry, options);
  assert.equal(retry.code, 200);
  assert.equal(database.count('orders'), 1);
});

test('a definite temporary SMTP rejection is retried after backoff; ambiguous disconnects are held', async () => {
  const database = fakeDatabase();
  const id = 'order_mail';
  const order = { ...pendingOrder(id), status: 'paid', emailDelivery: { status: 'queued' }, payment: { gateway: 'razorpay' } };
  database.seed('orders', id, order);
  let count = 0;
  const transporter = { async sendMail() {
    if (++count === 1) throw Object.assign(new Error('temporary rejection'), { responseCode: 451 });
    return { messageId: 'fixture' };
  } };
  const send = () => sendOrderConfirmationEmail(id, order, { db: database, transporter });
  assert.equal((await send()).status, 'failed');
  await send();
  assert.equal(count, 1);
  const delivery = database.read('orders', id).emailDelivery;
  database.seed('orders', id, { ...order, emailDelivery: { ...delivery, nextAttemptAt: '2000-01-01' } });
  await Promise.all([send(), send()]);
  assert.equal(count, 2);
  assert.equal(database.read('orders', id).emailDelivery.status, 'sent');
  database.seed('orders', id, order);
  transporter.sendMail = async () => { count++; throw Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT', command: 'CONN' }); };
  await send();
  await send();
  assert.equal(count, 3);
  assert.equal(database.read('orders', id).emailDelivery.nextAttemptAt, undefined);
});

test('SMTP acceptance followed by a failed receipt write keeps the durable sending claim', async () => {
  const database = fakeDatabase();
  const id = 'order_crash';
  database.seed('orders', id, { ...pendingOrder(id), emailDelivery: { status: 'queued' } });
  const transaction = database.runTransaction.bind(database);
  let failReceipt = false;
  database.runTransaction = callback => {
    if (failReceipt) {
      failReceipt = false;
      throw new Error('Simulated failure after SMTP accepted the message');
    }
    return transaction(callback);
  };
  let accepted = 0;
  const deliver = () => sendOrderConfirmationEmail(id, null, { db: database, transporter: {
    sendMail: async () => { failReceipt = true; return { messageId: String(++accepted) }; },
  } });
  await deliver();
  await deliver();
  assert.equal(accepted, 1);
  assert.equal(database.read('orders', id).emailDelivery.status, 'sending');
});

test('out-for-delivery notification is claimed once per production transition and retries safe SMTP failures', async () => {
  const database = fakeDatabase();
  const id = 'order_delivery';
  database.seed('orders', id, {
    ...pendingOrder(id), status: 'paid', fulfillmentStatus: 'production',
    customer: { name: 'Delivery Buyer', email: 'buyer@example.invalid' },
  });
  let sends = 0;
  const transporter = { async sendMail(message) {
    sends++;
    assert.equal(message.subject, 'Your VARATAAA Order Is Out for Delivery! 🚚');
    assert.match(message.html, /Your order is out for delivery/);
    assert.match(message.text, /Delivery Address: 1, Dummy address, Delhi, Delhi, 110001, IN/);
    if (sends === 1) throw Object.assign(new Error('temporary rejection'), { responseCode: 451 });
    return { messageId: 'delivery-' + sends };
  } };

  const transition = await transitionOrderFulfillment(id, 'out_for_delivery', 'admin_fixture', database);
  assert.equal(transition.previousStatus, 'production');
  assert.equal(transition.outForDeliveryEmailQueued, true);
  assert.equal(database.read('orders', id).fulfillmentStatus, 'out_for_delivery');
  assert.equal((await sendOutForDeliveryEmail(id, { db: database, transporter })).status, 'failed');
  const failed = database.read('orders', id).outForDeliveryEmail;
  assert.equal(failed.status, 'failed');
  assert.ok(failed.nextAttemptAt);

  await sendOutForDeliveryEmail(id, { db: database, transporter });
  assert.equal(sends, 1);
  database.seed('orders', id, { ...database.read('orders', id), outForDeliveryEmail: { ...failed, nextAttemptAt: '2000-01-01T00:00:00.000Z' } });
  await Promise.all([
    sendOutForDeliveryEmail(id, { db: database, transporter }),
    sendOutForDeliveryEmail(id, { db: database, transporter }),
  ]);
  assert.equal(sends, 2);
  assert.equal(database.read('orders', id).outForDeliveryEmail.status, 'sent');

  const refresh = await transitionOrderFulfillment(id, 'out_for_delivery', 'admin_fixture', database);
  assert.equal(refresh.outForDeliveryEmailQueued, false);
  await sendOutForDeliveryEmail(id, { db: database, transporter });
  assert.equal(sends, 2);

  for (const [orderId, status, nextStatus] of [
    ['order_production_delivered', 'production', 'delivered'],
    ['order_delivery_delivered', 'out_for_delivery', 'delivered'],
  ]) {
    database.seed('orders', orderId, { ...pendingOrder(orderId), status: 'paid', fulfillmentStatus: status });
    const result = await transitionOrderFulfillment(orderId, nextStatus, 'admin_fixture', database);
    assert.equal(result.outForDeliveryEmailQueued, false);
    assert.equal(database.read('orders', orderId).outForDeliveryEmail, undefined);
  }
});

test('out-for-delivery notification records a skipped delivery without reverting fulfillment', async () => {
  const database = fakeDatabase();
  const id = 'order_delivery_missing_email';
  database.seed('orders', id, { ...pendingOrder(id), status: 'paid', fulfillmentStatus: 'production', customer: { name: 'No Email' } });
  await transitionOrderFulfillment(id, 'out_for_delivery', 'admin_fixture', database);
  const result = await sendOutForDeliveryEmail(id, { db: database, transporter: { sendMail: async () => assert.fail('invalid recipient must not send') } });
  assert.equal(result.status, 'skipped');
  assert.equal(database.read('orders', id).fulfillmentStatus, 'out_for_delivery');
  assert.equal(database.read('orders', id).outForDeliveryEmail.reason, 'missing_or_invalid_recipient');
});


test('only explicitly confirmed admin recovery resumes a captured inventory conflict', async () => {
  const id = 'order_stock';
  const database = fakeDatabase();
  database.seed('pendingOrders', id, pendingOrder(id));
  database.seed('products', 'tee', { sizes: { M: 0 } });
  const options = { database, paymentGateway: webhookGateway(), sendConfirmation: async () => ({ status: 'sent' }) };
  await assert.rejects(recoverRazorpayOrder(id, 'admin', options), { code: 'captured-inventory-conflict' });
  database.seed('products', 'tee', { sizes: { M: 1 } });
  assert.equal((await recoverRazorpayOrder(id, 'scheduled', options)).outcome, 'manual_review');
  await assert.rejects(recoverRazorpayOrder(id, 'admin', options), { code: 'captured-inventory-conflict' });
  const result = await recoverRazorpayOrder(id, 'admin', { ...options, resolveInventory: true });
  assert.equal(result.created, true);
  assert.equal(database.read('products', 'tee').sizes.M, 0);
});

test('email worker drains a committed queued order and admin resend claims a failed delivery once', async () => {
  const database = fakeDatabase();
  const id = 'order_queue';
  const order = { ...pendingOrder(id), status: 'paid', payment: { gateway: 'razorpay' }, emailDelivery: { status: 'queued' } };
  database.seed('orders', id, { ...order, emailDelivery: { status: 'queued', nextAttemptAt: '2000-01-01' } });
  let sends = 0;
  const transporter = { sendMail: async () => ({ messageId: String(++sends) }) };
  database.seed('orders', 'order_legacy_mail', { ...order, emailDelivery: { status: 'failed', reason: 'smtp_not_configured' } });
  await reconcileRazorpayOrders(database, { transporter });
  assert.equal(database.read('orders', id).emailDelivery.status, 'sent');
  assert.equal(database.read('orders', 'order_legacy_mail').emailDelivery.status, 'sent');
  database.seed('orders', id, { ...order, emailDelivery: { status: 'failed', reason: 'smtp_delivery_failed' } });
  const retry = () => sendOrderConfirmationEmail(id, order, { db: database, transporter, manual: true });
  await Promise.all([retry(), retry()]);
  assert.equal(sends, 3);
  assert.equal(database.read('orders', id).emailDelivery.status, 'sent');
});


test('both admin recovery actions require a Firebase bearer token at the HTTP boundary', async () => {
  const server = app.listen(0, '127.0.0.1');
  try {
    await require('node:events').once(server, 'listening');
    for (const action of ['recover', 'resend-email']) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/orders/order_fixture/${action}`, { method: 'POST' });
      assert.equal(response.status, 401);
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});


test('scheduled verification retries a timeout once and preserves an unverifiable checkout', async () => {
  const id = 'order_offline';
  const database = fakeDatabase();
  const checkout = pendingOrder(id);
  database.seed('pendingOrders', id, checkout);
  let calls = 0;
  await reconcileRazorpayOrders(database, { paymentGateway: {
    async verifyWebhookPayment() {
      calls++;
      throw Object.assign(new Error('fixture timeout'), { name: 'TimeoutError' });
    },
  } });
  assert.equal(calls, 2);
  assert.deepEqual(database.read('pendingOrders', id), checkout);
  assert.equal(database.count('orders'), 0);
});


test('production deletion removes only the selected order and production mirror and preserves recovery context', async () => {
  const db = fakeDatabase();
  const id = 'order_delete';
  const order = { status: 'paid', fulfillmentStatus: 'production', payment: { gateway: 'razorpay' } };
  const pending = pendingOrder(id);
  db.seed('orders', id, order);
  db.seed('orders_production', id, order);
  db.seed('pendingOrders', id, pending);
  db.seed('orders', 'another', order);
  db.seed('orders_production', 'another', order);
  await deleteProductionOrder(db, id);
  assert.equal(db.read('orders', id), undefined);
  assert.equal(db.read('orders_production', id), undefined);
  assert.deepEqual(db.read('pendingOrders', id), pending);
  assert.deepEqual(db.read('orders', 'another'), order);
  assert.deepEqual(db.read('orders_production', 'another'), order);
  assert.deepEqual(db.read('deletedPaymentOrders', id), { deleted: true });
  await assert.rejects(deleteProductionOrder(db, id), { statusCode: 404 });
  for (const fulfillmentStatus of ['delivered', 'out_for_delivery', 'unknown']) {
    const other = { ...order, fulfillmentStatus };
    db.seed('orders', 'another', other);
    await assert.rejects(deleteProductionOrder(db, 'another'), { statusCode: 409 });
    assert.deepEqual(db.read('orders', 'another'), other);
    assert.equal(db.read('deletedPaymentOrders', 'another'), undefined);
  }
});

test('pending order deletion permanently removes the checkout and preserves other orders', async () => {
  const database = fakeDatabase();
  const checkout = pendingOrder('order_delete_pending');
  database.seed('pendingOrders', 'order_delete_pending', checkout);
  database.seed('pendingOrders', 'order_other', pendingOrder('order_other'));
  await deletePendingOrder(database, 'order_delete_pending');
  assert.equal(database.read('pendingOrders', 'order_delete_pending'), undefined);
  assert.deepEqual(database.read('pendingOrders', 'order_other'), pendingOrder('order_other'));
  assert.equal(database.count('orders'), 0);
  await assert.rejects(deletePendingOrder(database, 'order_delete_pending'), { statusCode: 404 });
  await assert.rejects(deletePendingOrder(database, 'order_missing'), { statusCode: 404 });
});

test('pending order deletion refuses records with a captured payment or review flag', async () => {
  const database = fakeDatabase();
  const captured = { ...pendingOrder('order_captured'), paymentStatus: 'captured' };
  const review = { ...pendingOrder('order_review'), recoveryIssue: 'amount_mismatch' };
  database.seed('pendingOrders', 'order_captured', captured);
  database.seed('pendingOrders', 'order_review', review);
  await assert.rejects(deletePendingOrder(database, 'order_captured'), { statusCode: 409 });
  await assert.rejects(deletePendingOrder(database, 'order_review'), { statusCode: 409 });
  assert.deepEqual(database.read('pendingOrders', 'order_captured'), captured);
  assert.deepEqual(database.read('pendingOrders', 'order_review'), review);
});
