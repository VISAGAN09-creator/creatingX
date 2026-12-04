// Razorpay server adapter. All calls requiring the key secret remain here.
const crypto = require('node:crypto');
const brand = require('../brand.cjs');

const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID;
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;
const RAZORPAY_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET;
const RAZORPAY_API_URL = 'https://api.razorpay.com/v1';

function credentialsConfigured() {
  return Boolean(RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET);
}

function authorizationHeader() {
  return `Basic ${Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString('base64')}`;
}

function secureEqual(expected, received) {
  if (typeof received !== 'string') return false;
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const receivedBuffer = Buffer.from(received, 'utf8');
  return expectedBuffer.length === receivedBuffer.length
    && crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
}

function verifyPaymentSignature({ orderId, paymentId, signature }) {
  if (!RAZORPAY_KEY_SECRET || !orderId || !paymentId || !signature) return false;
  const expected = crypto.createHmac('sha256', RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
  return secureEqual(expected, signature);
}

function verifyWebhookSignature(rawBody, signature) {
  if (!RAZORPAY_WEBHOOK_SECRET || !Buffer.isBuffer(rawBody) || !signature) return false;
  const expected = crypto.createHmac('sha256', RAZORPAY_WEBHOOK_SECRET).update(rawBody).digest('hex');
  return secureEqual(expected, signature);
}

async function razorpayRequest(path, options = {}) {
  if (!credentialsConfigured()) throw new Error('Razorpay credentials are not configured on the server.');
  const response = await fetch(`${RAZORPAY_API_URL}${path}`, {
    ...(options.method ? {} : { signal: AbortSignal.timeout(6000) }),
    ...options,
    headers: { Accept: 'application/json', Authorization: authorizationHeader(), ...options.headers },
  });
  if (!response.ok) throw Object.assign(new Error(`Razorpay request failed (HTTP ${response.status}).`), { retryable: response.status === 429 || response.status >= 500 });
  return response.json();
}

async function createOrder({ amount, currency = 'INR', receipt, items }) {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('A positive payment amount is required.');
  const amountInPaise = Math.round(amount * 100);
  if (!Number.isSafeInteger(amountInPaise) || amountInPaise <= 0 || currency !== 'INR'
    || Math.abs(amount * 100 - amountInPaise) > 0.000001) throw new Error('Payment amount is invalid.');
  const order = await razorpayRequest('/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      amount: amountInPaise,
      currency,
      receipt: String(receipt || `${brand.receiptPrefix}${Date.now()}`).slice(0, 40),
      notes: { item_count: String(Array.isArray(items) ? items.length : 0), brand: brand.id },
    }),
  });
  if (typeof order.id !== 'string' || !order.id || order.currency !== currency || order.amount !== amountInPaise) {
    console.error('[Payment Amount] Provider mismatch', { orderId: order.id, amountPaise: amountInPaise, razorpayAmountPaise: order.amount, currency: order.currency, amountValid: false });
    throw new Error('Razorpay returned an invalid order.');
  }
  return {
    orderId: order.id,
    amount: order.amount / 100,
    currency: order.currency,
    gatewayData: { keyId: RAZORPAY_KEY_ID, razorpayOrderId: order.id, amount: order.amount },
  };
}

async function verifyPayment({ orderId, paymentData, orderDetails }) {
  const paymentId = typeof paymentData?.razorpay_payment_id === 'string' ? paymentData.razorpay_payment_id.trim() : '';
  const paymentOrderId = typeof paymentData?.razorpay_order_id === 'string' ? paymentData.razorpay_order_id.trim() : '';
  const signature = typeof paymentData?.razorpay_signature === 'string' ? paymentData.razorpay_signature.trim() : '';
  if (paymentOrderId !== orderId || !verifyPaymentSignature({ orderId, paymentId, signature })) {
    return { verified: false, paymentStatus: 'signature_invalid' };
  }
  const payment = await razorpayRequest(`/payments/${encodeURIComponent(paymentId)}`);
  const expectedAmount = Math.round(Number(orderDetails?.totalAmount) * 100);
  const verified = payment.id === paymentId && payment.order_id === orderId && payment.status === 'captured'
    && payment.currency === 'INR' && !payment.amount_refunded && !payment.refund_status && Number.isSafeInteger(expectedAmount) && expectedAmount > 0 && payment.amount === expectedAmount;
  return {
    verified,
    gatewayPaymentId: payment.id || paymentId,
    gatewayOrderId: payment.order_id || paymentOrderId,
    orderAmount: Number(payment.amount) / 100,
    orderCurrency: payment.currency,
    paymentStatus: payment.status || 'unknown',
  };
}

async function getOrderBrand(orderId) {
  const order = await razorpayRequest(`/orders/${encodeURIComponent(orderId)}`);
  return order.notes && Object.hasOwn(order.notes, 'brand') ? order.notes.brand : undefined;
}

async function verifyWebhookPayment({ orderId, paymentId }) {
  let payment;
  if (paymentId) {
    payment = await razorpayRequest(`/payments/${encodeURIComponent(paymentId)}`);
  } else {
    const attempts = await razorpayRequest(`/orders/${encodeURIComponent(orderId)}/payments`);
    if (!Array.isArray(attempts.items)) throw new Error('Razorpay returned an incomplete payment list.');
    const captured = attempts.items.filter(item => item.status === 'captured');
    if (captured.length !== 1) {
      const allFailed = attempts.items.length > 0 && attempts.items.every(item => item.status === 'failed');
      return { verified: false, paymentStatus: captured.length ? 'multiple_captures' : allFailed ? 'failed' : 'capture_unconfirmed' };
    }
    payment = captured[0];
  }
  return {
    verified: Boolean(payment.id) && (!paymentId || payment.id === paymentId)
      && payment.order_id === orderId && payment.status === 'captured' && payment.currency === 'INR'
      && !payment.amount_refunded && !payment.refund_status && Number.isSafeInteger(payment.amount) && payment.amount > 0,
    gatewayPaymentId: payment.id,
    gatewayOrderId: payment.order_id,
    orderAmount: Number(payment.amount) / 100,
    orderCurrency: payment.currency,
    paymentStatus: payment.status || 'unknown',
  };
}

module.exports = {
  name: 'razorpay',
  gatewayName: 'razorpay',
  createOrder,
  getOrderBrand,
  verifyPayment,
  verifyWebhookPayment,
  verifyWebhookSignature,
};
