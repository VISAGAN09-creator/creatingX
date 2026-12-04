// Predeploy script: packages the selected brand with the server and gateway.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dest = __dirname;
const brandId = process.env.BRAND;
if (!brandId || !/^[a-z0-9_][a-z0-9_-]*$/.test(brandId)) {
  throw new Error('Set BRAND to a known brand before packaging Functions.');
}
const brandFile = path.join(root, 'brands', brandId, 'brand.json');
if (!fs.existsSync(brandFile)) throw new Error(`Unknown BRAND "${brandId}".`);
const brandData = JSON.parse(fs.readFileSync(brandFile, 'utf8'));
if (brandData.id !== brandId) throw new Error(`Brand file id "${brandData.id}" does not match BRAND "${brandId}".`);

// Copy server.cjs
fs.copyFileSync(path.join(root, 'server.cjs'), path.join(dest, 'server.cjs'));
fs.copyFileSync(path.join(root, 'brand.cjs'), path.join(dest, 'brand.cjs'));
fs.copyFileSync(brandFile, path.join(dest, 'brand.json'));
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
  fs.writeFileSync(envDest, `BRAND_ID=${brandId}\nCORS_ALLOWED_ORIGINS=${list.join(',')}\n`);
} else {
  fs.writeFileSync(envDest, `BRAND_ID=${brandId}\n`);
}
console.log('Predeploy copy complete.');
