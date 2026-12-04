import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { firebaseConfigForBrand } from '../scripts/firebase-brand-config.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('brand Firebase config preserves project settings and routes both API paths before the SPA fallback', () => {
  const source = fs.readFileSync(path.join(root, 'firebase.json'), 'utf8');
  const result = firebaseConfigForBrand(source, { basePath: '/metalflux/' });
  const rewrites = result.hosting.rewrites;
  assert.deepEqual(rewrites.filter((rewrite) => rewrite.function === 'api'), [
    { source: '/metalflux/api/**', function: 'api' },
    { source: '/api/**', function: 'api' },
  ]);
  assert.ok(rewrites.findIndex((rewrite) => rewrite.function === 'api') < rewrites.findIndex((rewrite) => rewrite.source === '**'));
  assert.equal(result.firestore.rules, 'firestore.rules');
  assert.equal(result.firestore.indexes, 'firestore.indexes.json');
  assert.equal(result.storage.rules, 'storage.rules');
  assert.equal(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'), source);
});

test('deploy dry run prints commands without creating a brand config or deploying', () => {
  const config = path.join(root, 'firebase.brand-varataaa.json');
  const result = spawnSync(process.execPath, ['scripts/deploy.mjs', 'varataaa', '--dry-run'], {
    cwd: root, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /cross-env BRAND=varataaa npm run build:brand/);
  assert.match(result.stdout, /firebase deploy --project varataaa --only hosting,functions,firestore:rules,firestore:indexes,storage/);
  assert.match(result.stdout, /no build or deploy command was executed/i);
  assert.equal(fs.existsSync(config), false);
});
