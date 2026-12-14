const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
for (const file of ['server.cjs', 'inventory-stocks.cjs', 'customer-auth.cjs', 'shipping.cjs', 'shipping-rates.json', 'gateway/index.cjs', 'gateway/razorpay.cjs']) {
  assert.deepEqual(
    fs.readFileSync(path.join(__dirname, file)),
    fs.readFileSync(path.join(root, file)),
    `Functions package is stale: ${file}. Run copy-server before deployment.`,
  );
}

// Load the packaged app without local credentials or external requests.
const originalCwd = process.cwd();
let app;
try {
  process.chdir(os.tmpdir());
  ({ app } = require('./server.cjs'));
  const scheduled = require('./index.js').reconcileRazorpayOrders;
  // The SDK needs a project name to construct local trigger metadata.
  process.env.GCLOUD_PROJECT ||= 'demo-package-verification';
  assert.equal(scheduled.__endpoint.scheduleTrigger.schedule, 'every 15 minutes');
} finally {
  process.chdir(originalCwd);
}

for (const [route, method] of [
  ['/api/checkout-preview', 'post'], ['/api/create-order', 'post'], ['/api/verify-payment', 'post'], ['/api/razorpay-webhook', 'post'],
  ['/api/admin/orders/:orderId/recover', 'post'], ['/api/admin/orders/:orderId/resend-email', 'post'],
  ['/api/admin/inventory-stocks', 'post'], ['/api/admin/inventory-stocks/:typeId/colors', 'put'],
  ['/api/customer/send-code', 'post'], ['/api/customer/verify-code', 'post'],
]) {
  assert.ok(
    app.router.stack.some((layer) => layer.route?.path === route && layer.route.methods[method]),
    `Functions package is missing ${method.toUpperCase()} ${route}.`,
  );
}
console.log('Functions package matches root source and registers checkout, payment, and admin routes.');
