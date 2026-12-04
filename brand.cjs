const fs = require('node:fs');
const path = require('node:path');

const id = process.env.BRAND_ID || process.env.BRAND || 'varataaa';
const packagedBrand = path.join(__dirname, 'brand.json');
const sourceBrand = path.join(__dirname, 'brands', id, 'brand.json');
const brandFile = fs.existsSync(packagedBrand) ? packagedBrand : sourceBrand;
if (!fs.existsSync(brandFile)) throw new Error(`Unknown brand "${id}" (${path.relative(__dirname, brandFile)}).`);

const data = JSON.parse(fs.readFileSync(brandFile, 'utf8'));
if (data.id !== id) throw new Error(`Brand file id "${data.id}" does not match active brand "${id}".`);
const projectId = data.firebase?.projectId || process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT;
const basePath = data.basePath === '/' ? '' : data.basePath;

module.exports = Object.freeze({
  id: data.id,
  name: data.name,
  email: data.email,
  logo: data.logo,
  logoUrl: projectId ? `https://${projectId}.web.app${basePath}/${data.logo}` : null,
  receiptPrefix: data.receiptPrefix,
  basePath: data.basePath,
});
