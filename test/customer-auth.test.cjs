const assert = require('node:assert/strict');
const test = require('node:test');
const { createCustomerAuth } = require('../customer-auth.cjs');

function setup(overrides = {}) {
  const data = new Map();
  let queue = Promise.resolve();
  const snapshot = (path) => ({ id: path.split('/')[1], exists: data.has(path), data: () => structuredClone(data.get(path)) });
  const database = {
    collection: (collection) => ({
      doc: (id) => ({ path: `${collection}/${id}`, get: async () => snapshot(`${collection}/${id}`) }),
      where: (field, op, value) => ({ get: async () => ({ docs: [...data.keys()].filter((path) => path.startsWith(`${collection}/`) && data.get(path)[field] === value).map(snapshot) }) }),
    }),
    runTransaction(callback) {
      const run = queue.then(async () => {
        const writes = [];
        const result = await callback({
          get: async (ref) => snapshot(ref.path),
          set: (ref, value, options) => writes.push(() => data.set(ref.path, options?.merge ? { ...data.get(ref.path), ...value } : value)),
          update: (ref, value) => writes.push(() => data.set(ref.path, { ...data.get(ref.path), ...value })),
        });
        writes.forEach((write) => write()); return result;
      });
      queue = run.catch(() => {}); return run;
    },
  };
  let time = 1800000000000;
  let failMail = false;
  const mail = [];
  const logs = [];
  const diagnostics = [];
  let user = null;
  let created = 0;
  const auth = {
    getUserByEmail: async () => { if (!user) throw { code: 'auth/user-not-found' }; return user; },
    createUser: async (fields) => { created++; user = { uid: 'customer-one', ...fields, providerData: [] }; return user; },
    updateUser: async (uid, fields) => (user = { ...user, ...fields }),
    createCustomToken: async (uid) => `custom-token-${uid}`,
    getUser: async () => user,
    verifyIdToken: async (token, revoked) => { assert.equal(revoked, true); if (token !== 'valid') throw new Error(); return { uid: 'customer-one', email: 'customer@example.test', email_verified: true }; },
  };
  const service = createCustomerAuth({ database, auth: () => auth, secret: () => 'test-only-key-with-at-least-32-bytes',
    timestamp: () => new Date(time).toISOString(), now: () => time,
    sendMail: async (value) => { if (failMail) throw new Error('SMTP details must not escape'); mail.push(value); },
    orderResponse: (orderId, order) => ({ orderId, ...order }),
    logError: (line) => logs.push(line),
    log: (line) => diagnostics.push(line),
    ...overrides,
  });
  return { service, data, mail, auth, logs, diagnostics, advance: (ms) => { time += ms; }, code: () => mail.at(-1).text.match(/\b\d{6}\b/)[0],
    setUser: (value) => { user = value; }, failMail: () => { failMail = true; }, created: () => created };
}
const email = 'customer@example.test';

test('missing OTP key reproduces 503 before generation or SMTP; dependency diagnostics are safe', async () => {
  const express = require('express');
  for (const [overrides, expected, status] of [
    [{ secret: () => undefined }, 'otp_secret_missing', 503],
    [{ secret: () => 'short' }, 'otp_secret_short', 503],
    [{ database: null }, 'database_unavailable', 503],
    [{ database: { collection: () => { throw Object.assign(new Error('private-provider-details'), { code: 7 }); } } }, 'firestore_permission_denied', 503],
    [{ database: { collection: () => { throw new Error('private-provider-details'); } } }, 'internal_error', 500],
  ]) {
    const f = setup(overrides); const app = express(); app.use(express.json()); f.service.register(app);
    const server = app.listen(0);
    try {
      const result = await fetch(`http://127.0.0.1:${server.address().port}/api/customer/send-code`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }),
      });
      assert.equal(result.status, status);
      const body = await result.text();
      assert.doesNotMatch(body, /private-provider-details|otp_secret|token/);
      assert.equal(f.mail.length, 0);
      assert.equal(f.logs.length, 1);
      assert.ok(f.logs[0].endsWith(expected));
      assert.doesNotMatch(f.logs.join(''), /private-provider-details|customer@example/);
    } finally { await new Promise((resolve) => server.close(resolve)); }
  }
});

test('SMTP failure logs only a safe category and invalidates its challenge', async () => {
  const f = setup({ sendMail: async () => { throw Object.assign(new Error('private-recipient-and-mail-content'), { code: 'EAUTH' }); } });
  await assert.rejects(f.service.sendCode(email, 'ip'), { status: 503 });
  assert.deepEqual(f.logs, ['[Customer Auth] send-code email delivery failed: EAUTH']);
  assert.equal([...f.data.values()].find((record) => record.challenge).consumed, true);
});

test('OTP delivery, hashed persistence, Firebase custom token and one-time consumption', async () => {
  const f = setup();
  const sent = await f.service.sendCode(` ${email.toUpperCase()} `, 'ip');
  assert.match(f.code(), /^\d{6}$/);
  const stored = [...f.data.values()].find((value) => value.digest);
  assert.equal(stored.digest.length, 64);
  assert.notEqual(stored.digest, f.code());
  assert.equal(JSON.stringify(sent).includes(f.code()), false);
  assert.equal((await f.service.verifyCode(email, f.code())).token, 'custom-token-customer-one');
  await assert.rejects(f.service.verifyCode(email, f.code()), { status: 400 });
  assert.equal(f.created(), 1);
});
test('OTP diagnostics and public failures distinguish record, expiry and comparison without secrets', async () => {
  const express = require('express');
  const f = setup(); const app = express(); app.use(express.json()); f.service.register(app);
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/customer`;
    const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const missing = await post('/verify-code', { email, code: '000000' });
    assert.equal((await missing.json()).code, 'otp_missing');
    await f.service.sendCode(email, 'ip');
    const wrong = await post('/verify-code', { email, code: f.code() === '000000' ? '111111' : '000000' });
    assert.equal((await wrong.json()).code, 'otp_incorrect');
    f.advance(300000);
    const expired = await post('/verify-code', { email, code: f.code() });
    assert.equal((await expired.json()).code, 'otp_expired');
    const output = f.diagnostics.join('\n');
    assert.match(output, /send-code received.*emailId=/);
    assert.match(output, /otp-record written.*emailId=/);
    assert.match(output, /verify-code record.*record=not_found.*result=otp_missing/);
    assert.match(output, /verify-code record.*result=otp_expired.*expiry=failed/);
    assert.match(output, /verify-code record.*result=otp_incorrect.*comparison=failed/);
    assert.match(output, /otp-secret configured=true validLength=true/);
    assert.doesNotMatch(output, new RegExp(f.code()));
    assert.doesNotMatch(output, /test-only-key-with-at-least-32-bytes|customer@example\.test/);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});
test('five incorrect attempts lock even the correct OTP; expiry rejects', async () => {
  const f = setup(); await f.service.sendCode(email, 'ip');
  const wrong = f.code() === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) await assert.rejects(f.service.verifyCode(email, wrong), { status: 400 });
  await assert.rejects(f.service.verifyCode(email, f.code()), { status: 400 });
  f.advance(60000); await f.service.sendCode(email, 'ip'); f.advance(300000);
  await assert.rejects(f.service.verifyCode(email, f.code()), { status: 400 });
});
test('concurrent requests, resend cooldown, replaced challenge, hourly limits', async () => {
  const f = setup();
  const sent = await Promise.allSettled([f.service.sendCode(email, 'ip'), f.service.sendCode(email, 'ip')]);
  assert.equal(sent.filter((r) => r.status === 'fulfilled').length, 1);
  const old = [...f.data.values()].find((value) => value.challenge);
  const oldCode = f.code();
  f.advance(60000); await f.service.sendCode(email, 'ip');
  const fresh = [...f.data.values()].find((value) => value.challenge);
  assert.notEqual(fresh.challenge, old.challenge);
  assert.notEqual(fresh.digest, old.digest);
  await assert.rejects(f.service.verifyCode(email, oldCode), { status: 400 });
  for (let i = 0; i < 3; i++) { f.advance(60000); await f.service.sendCode(email, 'ip'); }
  f.advance(60000); await assert.rejects(f.service.sendCode(email, 'ip'), { status: 429 });
});
test('only one concurrent verification succeeds and existing Google identity keeps its UID', async () => {
  const f = setup(); f.setUser({ uid: 'google-uid', email, emailVerified: true, providerData: [{ providerId: 'google.com' }] });
  await f.service.sendCode(email, 'ip');
  const results = await Promise.allSettled([f.service.verifyCode(email, f.code()), f.service.verifyCode(email, f.code())]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'fulfilled').value.token, 'custom-token-google-uid');
  assert.equal(f.created(), 0);
});
test('invalid email, unavailable delivery, and privileged identities fail closed', async () => {
  const f = setup(); await assert.rejects(f.service.sendCode('bad', 'ip'), { status: 400 });
  f.failMail(); await assert.rejects(f.service.sendCode(email, 'ip'), { status: 503 });
  assert.equal([...f.data.values()].find((value) => value.challenge).consumed, true);
  for (const extra of [{ customClaims: { admin: true } }, { providerData: [{ providerId: 'password' }] }, { disabled: true }]) {
    const g = setup(); g.setUser({ uid: 'admin', email, emailVerified: true, ...extra });
    await g.service.sendCode(email, 'ip'); await assert.rejects(g.service.verifyCode(email, g.code()), { status: 400 });
  }
});
test('verified token required, optional guest remains null, client UID has no effect', async () => {
  const f = setup();
  assert.equal(await f.service.identity({ get: () => undefined, body: { customerUid: 'victim' } }, true), null);
  await assert.rejects(f.service.identity({ get: () => 'Bearer forged' }, true), { status: 401 });
  assert.equal((await f.service.identity({ get: () => 'Bearer valid' })).uid, 'customer-one');
  f.auth.verifyIdToken = async () => ({ uid: 'one', email, email_verified: false });
  await assert.rejects(f.service.identity({ get: () => 'Bearer valid' }), { status: 401 });
});
test('profile preserves edits and creation date; rejects privilege and payment fields', async () => {
  const f = setup(); f.setUser({ uid: 'one', email, emailVerified: true, displayName: 'Google Name' });
  const first = await f.service.profile({ uid: 'one' });
  await f.service.profile({ uid: 'one' }, { displayName: 'Chosen Name', phoneNumber: '+91 9999999999' });
  f.advance(1000); const again = await f.service.profile({ uid: 'one' });
  assert.equal(again.displayName, 'Chosen Name'); assert.equal(again.createdAt, first.createdAt);
  await assert.rejects(f.service.profile({ uid: 'one' }, { displayName: 'X', phoneNumber: '', admin: true }), { status: 400 });
});
test('orders enforce UID, exclude guest/unpaid orders, sort latest first and reflect admin updates', async () => {
  const f = setup();
  f.data.set('orders/older', { customerUid: 'one', status: 'paid', createdAt: '2026-01-01' });
  f.data.set('orders/newer', { customerUid: 'one', status: 'paid', createdAt: '2026-02-01', fulfillmentStatus: 'production' });
  f.data.set('orders/victim', { customerUid: 'two', status: 'paid' });
  f.data.set('orders/guest', { status: 'paid', customer: { email } });
  f.data.set('orders/failed', { customerUid: 'one', status: 'failed' });
  assert.deepEqual((await f.service.orders({ uid: 'one' })).map((o) => o.orderId), ['newer', 'older']);
  for (const id of ['victim', 'guest', 'failed', 'missing']) await assert.rejects(f.service.orders({ uid: 'one' }, id), { status: 404 });
  f.data.get('orders/newer').fulfillmentStatus = 'delivered';
  assert.equal((await f.service.orders({ uid: 'one' }, 'newer')).fulfillmentStatus, 'delivered');
});

test('IP send budget applies across emails and resets after an hour', async () => {
  const f = setup();
  for (let i = 0; i < 20; i++) await f.service.sendCode(`customer${i}@example.test`, 'same-ip');
  await assert.rejects(f.service.sendCode('extra@example.test', 'same-ip'), { status: 429 });
  f.advance(3600000);
  await f.service.sendCode('extra@example.test', 'same-ip');
});

test('HTTP customer routes deny unauthenticated reads and expose no order-write endpoint', async () => {
  const express = require('express');
  const f = setup(); const app = express(); app.use(express.json()); f.service.register(app);
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/customer`;
    for (const route of ['/profile', '/orders', '/orders/victim']) {
      const result = await fetch(base + route);
      assert.equal(result.status, 401); assert.equal(result.headers.get('cache-control'), 'no-store');
    }
    const write = await fetch(base + '/orders/victim', { method: 'PATCH', headers: { Authorization: 'Bearer valid', 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'paid' }) });
    assert.equal(write.status, 404);
    const invalid = await fetch(base + '/verify-code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, code: '000000' }) });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).token, undefined);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('rules exclude new sensitive collections from the public catalog wildcard', () => {
  const rules = require('node:fs').readFileSync(require('node:path').join(__dirname, '../firestore.rules'), 'utf8');
  for (const collection of ['users', 'customerOtp', 'customerAuthLimits', 'orders', 'pendingOrders', 'paymentWebhookEvents', 'inventoryStocks']) {
    assert.ok(rules.includes(`collectionName != '${collection}'`));
  }
  assert.match(rules, /match \/inventoryStocks\/\{typeId\} \{\s+allow read, write: if false;\s+match \/colors\/\{colorId\} \{\s+allow read, write: if false;/);
  assert.doesNotMatch(rules, /allow write:\s*if true/);
});
