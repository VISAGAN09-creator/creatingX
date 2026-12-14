// Predeploy script: copies server sources, gateway/, and filtered .env into functions/
// so the Cloud Function has access to the Express app and payment adapters.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dest = __dirname;

// Copy server.cjs
fs.copyFileSync(path.join(root, 'server.cjs'), path.join(dest, 'server.cjs'));
fs.copyFileSync(path.join(root, 'inventory-stocks.cjs'), path.join(dest, 'inventory-stocks.cjs'));
fs.copyFileSync(path.join(root, 'customer-auth.cjs'), path.join(dest, 'customer-auth.cjs'));
fs.copyFileSync(path.join(root, 'shipping.cjs'), path.join(dest, 'shipping.cjs'));
fs.copyFileSync(path.join(root, 'shipping-rates.json'), path.join(dest, 'shipping-rates.json'));
const shippingPolicy = path.join(root, 'shipping-policy.json');
if (fs.existsSync(shippingPolicy)) {
  fs.copyFileSync(shippingPolicy, path.join(dest, 'shipping-policy.json'));
}
console.log('Copied server.cjs');

// Copy gateway/ directory
const gatewayDir = path.join(root, 'gateway');
const destGateway = path.join(dest, 'gateway');
if (!fs.existsSync(destGateway)) fs.mkdirSync(destGateway);
const gatewayFiles = new Set(fs.readdirSync(gatewayDir));
for (const file of fs.readdirSync(destGateway)) {
  if (!gatewayFiles.has(file)) {
    fs.unlinkSync(path.join(destGateway, file));
    console.log(`Removed obsolete gateway/${file}`);
  }
}
for (const file of gatewayFiles) {
  fs.copyFileSync(path.join(gatewayDir, file), path.join(destGateway, file));
  console.log(`Copied gateway/${file}`);
}

// Only the CORS origin list is local runtime configuration. Credentials are runtime bindings.
const envSrc = path.join(root, '.env');
const envDest = path.join(dest, '.env');
const origins = fs.existsSync(envSrc) ? require('dotenv').parse(fs.readFileSync(envSrc)).CORS_ALLOWED_ORIGINS : '';
if (origins) {
  const list = origins.split(',').map(value => value.trim().replace(/\/+$/, ''));
  if (!list.every(value => {
    try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && url.origin === value; }
    catch { return false; }
  })) throw new Error('Invalid CORS_ALLOWED_ORIGINS configuration.');
  fs.writeFileSync(envDest, 'CORS_ALLOWED_ORIGINS=' + list.join(',') + '\n');
} else {
  fs.rmSync(envDest, { force: true });
}
console.log('Predeploy copy complete.');
