const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const filename = path.join(__dirname, '../src/components/CheckoutPage.tsx');
const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;
const loaded = { exports: {} };
const mocks = {
  'lucide-react': { HelpCircle: () => null },
  '../../shipping-rates.json': require('../shipping-rates.json'),
  '../utils/format': { formatPrice: (value) => `INR ${value}` },
  '../utils/sitePaths': { mainWebsitePath: '/varataaa', policyPagePath: (slug) => `/varataaa/${slug}` },
  '../lib/paymentApi': {}, '../lib/customerApi': {}, '../lib/firebase': { auth: { currentUser: null } },
  '../brand': { brand: { name: 'VARATAAA' } },
  'firebase/auth': {}, './BrandLogo': { BrandLogo: () => null }, './SmartImage': { SmartImage: () => null },
  '../lib/paymentGateway': {},
};
new Function('require', 'exports', 'module', output)((name) => Object.hasOwn(mocks, name) ? mocks[name] : require(name), loaded.exports, loaded);
const session = { loading: false, error: '', user: null, profile: null, logout: async () => {} };
function render(changes = {}) {
  return renderToStaticMarkup(React.createElement(loaded.exports.CheckoutPage, {
    session: { ...session, ...changes }, lines: [], onClearCart: () => {}, onBack: () => {},
  }));
}

test('logged-out checkout replaces email input with Sign in and does not render delivery fields', () => {
  const html = render();
  assert.match(html, />Contact</);
  assert.match(html, /Sign in to save this purchase to your account/);
  assert.match(html, />Sign in<\/button>/);
  assert.doesNotMatch(html, /type="email"|>Delivery<|placeholder="Door No\."|placeholder="Phone Number"/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>[\s\S]*?Pay Now/);
});

test('loading, unverified users, profile-only data and failed sessions cannot unlock delivery', () => {
  for (const changes of [
    { loading: true, user: { email: 'test@example.invalid', emailVerified: true } },
    { user: { email: 'test@example.invalid', emailVerified: false } },
    { profile: { email: 'test@example.invalid', emailVerified: true } },
    { error: 'Expired session', user: { email: 'test@example.invalid', emailVerified: true } },
  ]) assert.doesNotMatch(render(changes), />Delivery<|placeholder="Door No\."/);
});

test('verified Firebase user unlocks existing delivery fields and displays account email', () => {
  const html = render({ user: { uid: 'one', email: 'verified@example.invalid', emailVerified: true }, profile: { email: 'stale@example.invalid' } });
  assert.match(html, />Signed in</);
  assert.match(html, /verified@example\.invalid/);
  assert.doesNotMatch(html, /stale@example\.invalid|type="email"/);
  assert.match(html, />Delivery</);
  for (const placeholder of ['Name', 'Door No.', 'Address Line 1', 'Address Line 2 (optional)', 'City', 'Pincode', 'Phone Number']) {
    assert.ok(html.includes(`placeholder="${placeholder}"`));
  }
  assert.match(html, />Sign out<\/button>/);
  assert.doesNotMatch(render({ user: null }), />Delivery</);
});
