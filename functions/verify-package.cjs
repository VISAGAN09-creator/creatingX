const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const brandId = process.env.BRAND;
assert.ok(brandId, 'Set BRAND before verifying the Functions package.');
assert.match(brandId, /^[a-z0-9_][a-z0-9_-]*$/, `Invalid BRAND "${brandId}".`);
const sourceBrand = path.join(root, 'brands', brandId, 'brand.json');
assert.ok(fs.existsSync(sourceBrand), `Unknown BRAND "${brandId}".`);
for (const file of ['server.cjs', 'brand.cjs', 'customer-auth.cjs', 'shipping.cjs', 'shipping-rates.json', 'gateway/index.cjs', 'gateway/razorpay.cjs']) {
  assert.deepEqual(
    fs.readFileSync(path.join(__dirname, file)),
    fs.readFileSync(path.join(root, file)),
    `Functions package is stale: ${file}. Run copy-server before deployment.`,
  );
}
assert.deepEqual(
  fs.readFileSync(path.join(__dirname, 'brand.json')),
  fs.readFileSync(sourceBrand),
  `Functions brand is stale for ${brandId}. Run copy-server before deployment.`,
);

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

for (const route of ['/api/checkout-preview', '/api/create-order', '/api/verify-payment', '/api/razorpay-webhook', '/api/admin/orders/:orderId/recover', '/api/admin/orders/:orderId/resend-email', '/api/customer/send-code', '/api/customer/verify-code']) {
  assert.ok(
    app.router.stack.some((layer) => layer.route?.path === route && layer.route.methods.post),
    `Functions package is missing POST ${route}.`,
  );
}
console.log('Functions package matches root source and registers checkout/payment routes.');
