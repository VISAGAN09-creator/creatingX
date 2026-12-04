const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function paymentApiPathFor(basePath, pathname) {
  const filename = path.join(__dirname, '../src/lib/paymentApi.ts');
  const source = fs.readFileSync(filename, 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} };
  new Function('require', 'exports', 'module', code)(
    name => name === '../brand' ? { brand: { basePath } } : require(name),
    module.exports,
    module,
  );
  global.window = { location: { pathname } };
  const result = module.exports.paymentApiPath('/create-order');
  delete global.window;
  return result;
}

test('payment API supports both a brand-mounted site and root hosting', () => {
  assert.equal(paymentApiPathFor('/oak-store', '/oak-store/checkout'), '/oak-store/api/create-order');
  assert.equal(paymentApiPathFor('/oak-store', '/checkout'), '/api/create-order');
  assert.equal(paymentApiPathFor('/', '/checkout'), '/api/create-order');
});
