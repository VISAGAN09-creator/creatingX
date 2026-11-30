const test = require('node:test');
const assert = require('node:assert/strict');
const cwd = process.cwd();
process.chdir(require('node:os').tmpdir());
const { app, limitAdminOperation, adminQuota } = require('../server.cjs');
process.chdir(cwd);

test('parallel tabs and instances share a UID quota; other UIDs and operations stay independent', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const docs = new Map();
  let queue = Promise.resolve();
  const collection = name => ({ doc: key => ({ collection: bucket => ({ doc: uid => [name,key,bucket,uid].join('/') }) }) });
  const instance = () => ({
    collection,
    runTransaction(fn) {
      const result = queue.then(() => fn({
        get: async key => ({ data: () => docs.get(key) }), set: (key, value) => docs.set(key, value),
      }));
      queue = result.catch(() => {});
      return result;
    },
  });
  const request = async (uid, path = '/orders', method = 'GET') => {
    const res = { code: 200, set(key,value) { this[key] = value; return this; },
      status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await limitAdminOperation({ method, path, adminUser: { uid }, query: { page: '1' } }, res, () => {}, instance());
    return res;
  };
  const burst = await Promise.all(Array.from({length: 63}, () => request('first')));
  assert.equal(burst.filter(r => r.code === 200).length, 60);
  assert.equal(burst[60].code, 429);
  assert.equal(burst[60].body.code, 'rate_limited');
  assert.equal(burst[60]['Retry-After'], '60');
  assert.equal((await request('second')).code, 200);
  assert.equal((await request('first', '/orders/walk-in','POST')).code, 200);
  assert.equal((await request('first', '/inventory')).code, 200);
  now += 59001;
  assert.equal((await request('first'))['Retry-After'], '1');
  now += 999;
  assert.equal((await request('first')).code, 200);
  assert.deepEqual(adminQuota('GET','/orders',true,true), ['export',30]);
});


test('admin order reads verify token revocation and require an admin claim before charging quota', async t => {
  const admin = require('firebase-admin');
  const fixture = admin.initializeApp({projectId:'demo-test'});
  const verify = t.mock.method(fixture.auth(), 'verifyIdToken', async (token, checkRevoked) => {
    assert.equal(checkRevoked, true);
    return { uid: 'fixture', admin: false };
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await require('node:events').once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/api/admin/orders?page=1&status=production`;
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, {headers:{Authorization:'Bearer fixture'}})).status, 403);
    assert.equal(verify.mock.callCount(), 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fixture.delete();
  }
});
