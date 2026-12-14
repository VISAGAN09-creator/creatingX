const assert = require('node:assert/strict');
const test = require('node:test');
const { SIZES, cleanName, nameKey, quantities, totalOf } = require('../inventory-stocks.cjs');

test('Inventory-Stocks normalizes names and accepts only safe whole-number size quantities', () => {
  assert.deepEqual(SIZES, ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL']);
  assert.equal(cleanName('  Acid   Wash  '), 'Acid Wash');
  assert.equal(nameKey('  ACID wash '), 'acid wash');
  const stock = Object.fromEntries(SIZES.map((size, index) => [size, index]));
  assert.deepEqual(quantities(stock), stock);
  assert.equal(totalOf(stock), 28);
  assert.equal(quantities({ ...stock, XL: -1 }), null);
  assert.equal(quantities({ ...stock, XL: 1.5 }), null);
  assert.equal(quantities({ ...stock, XL: '2' }), null);
  assert.equal(quantities({ ...stock, XL: Number.MAX_SAFE_INTEGER }), null);
});

test('Inventory-Stocks API remains behind the existing admin token guard', async () => {
  const cwd = process.cwd();
  process.chdir(require('node:os').tmpdir());
  const { app } = require('../server.cjs');
  process.chdir(cwd);
  const server = app.listen(0, '127.0.0.1');
  try {
    await require('node:events').once(server, 'listening');
    const root = `http://127.0.0.1:${server.address().port}/api/admin/inventory-stocks`;
    assert.equal((await fetch(root)).status, 401);
    assert.equal((await fetch(root, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Oversized' }) })).status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
