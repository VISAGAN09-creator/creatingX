const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

function load(file, mocks, globals = {}, expose = '') {
  const source = fs.readFileSync(path.join(__dirname, '../src', file), 'utf8').replaceAll('import.meta.env', '({})');
  const output = ts.transpileModule(source + expose, { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const exports = {};
  vm.runInNewContext(output, { exports, require: name => mocks[name] ?? {}, ...globals });
  return exports;
}

test('analytics starts only once after affirmative consent', async () => {
  let consent;
  let listener;
  let calls = 0;
  load('lib/firebase.ts', {
    '../utils/cookies': { getCookie: () => consent },
    'firebase/analytics': { isSupported: async () => true, getAnalytics: () => calls++ },
    'firebase/app': { getApps: () => [], initializeApp() {} },
    'firebase/auth': { getAuth() {} }, 'firebase/storage': { getStorage() {} },
    'firebase/firestore': { getFirestore() {} },
  }, { window: { addEventListener: (_, cb) => { listener = cb; } } });
  consent = 'essential';
  await listener();
  assert.equal(calls, 0);
  consent = 'accepted';
  await Promise.all([listener(), listener()]);
  assert.equal(calls, 1);
});

test('product links handle malformed encoding and preserve encoded identifiers', () => {
  const location = { pathname: '/', hash: '#product-%' };
  const router = load('hooks/useRouter.ts', { '../config/features': { CUSTOMIZER_ENABLED: true, TOTD_ENABLED: true } }, {window: {location}}, '\nexport { pageFromHash, productIdFromHash, pageFromPathname };');
  assert.equal(router.pageFromHash(), 'notFound');
  location.hash = '#product-a%20b';
  assert.equal(router.pageFromHash(), 'productDetail');
  assert.equal(router.productIdFromHash(), 'a b');
});

test('path routing keeps the mounted home, policy, and admin routes and rejects unknown paths', () => {
  const router = load('hooks/useRouter.ts', {}, { window: { location: { pathname: '/', hash: '' } } }, '\nexport { pageFromPathname };');

  assert.equal(router.pageFromPathname('/varataaa/'), null);
  assert.equal(router.pageFromPathname('/varataaa'), null);
  assert.equal(router.pageFromPathname('/'), null);
  assert.equal(router.pageFromPathname('/varataaa/privacy-policy'), 'privacy-policy');
  assert.equal(router.pageFromPathname('/varataaa/admin'), 'admin');
  assert.equal(router.pageFromPathname('/varataaa/admin/unknown-route'), 'notFound');
  assert.equal(router.pageFromPathname('/varataaa/efssfdrgfr'), 'notFound');
});

test('refresh without a payment callback opens the owner-authorized order view', () => {
  let destination;
  const component = load('components/PaymentReturnPage.tsx', {
    react: {useState: initial => [initial, () => {}], useRef: current => ({current}), useEffect: fn => fn()},
    'react/jsx-runtime': require('react/jsx-runtime'),
    './BrandLogo': {BrandLogo: () => null},
  }, { window: {location: {replace: value => { destination = value; }}}, sessionStorage: {getItem: () => null} });
  component.PaymentReturnPage({orderId: 'order_dummy', onBack() {}});
  assert.equal(destination, '#orders?id=order_dummy');
});

test('a delayed profile save cannot refresh the next signed-in customer', async () => {
  const auth = {currentUser: {uid: 'first'}};
  let resolve;
  let refreshes = 0;
  const { Profile } = load('components/CustomerAccount.tsx', {
    react: {useState: initial => [initial, () => {}]},
    '../lib/firebase': {auth},
    '../lib/customerApi': {customerApi: () => new Promise(done => {resolve = done;})},
    'react/jsx-runtime': require('react/jsx-runtime'),
  }, {}, '\nexport { Profile };');
  const tree = Profile({profile: {uid: 'first'}, session: {retry: () => refreshes++}});
  const form = tree.props.children.find(child => child?.type === 'form');
  const save = form.props.onSubmit({preventDefault() {}});
  auth.currentUser = {uid: 'second'};
  resolve({profile: {uid: 'first'}});
  await save;
  assert.equal(refreshes, 0);
});
