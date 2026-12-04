import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { firebaseConfigForBrand } from './firebase-brand-config.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const brandRoot = path.join(root, 'brands');
const firebaseRc = JSON.parse(fs.readFileSync(path.join(root, '.firebaserc'), 'utf8'));
const originalFirebaseConfig = fs.readFileSync(path.join(root, 'firebase.json'), 'utf8');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const targets = args.filter((arg) => arg !== '--dry-run');
if (targets.length !== 1 || (targets[0] !== 'all' && !/^[a-z0-9][a-z0-9_-]*$/.test(targets[0]))) {
  throw new Error('Usage: npm run deploy -- <brand|all> [--dry-run]');
}

function loadBrand(id) {
  const filename = path.join(brandRoot, id, 'brand.json');
  if (!fs.existsSync(filename)) throw new Error(`Unknown brand "${id}".`);
  const brand = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (brand.id !== id) throw new Error(`Brand file id "${brand.id}" does not match folder "${id}".`);
  if (!firebaseRc.projects?.[id]) throw new Error(`Missing Firebase project alias "${id}" in .firebaserc.`);
  return brand;
}

function run(command, commandArgs, env) {
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status ?? 'unknown'}.`);
}

const ids = targets[0] === 'all'
  ? fs.readdirSync(brandRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
    .map((entry) => entry.name).sort()
  : targets;
if (!ids.length) throw new Error('No deployable brand folders were found.');
const brands = ids.map(loadBrand);
const completed = [];
let failed = null;

for (const brand of brands) {
  const buildCommand = `cross-env BRAND=${brand.id} npm run build:brand`;
  const configName = `firebase.brand-${brand.id}.json`;
  const deployArgs = [
    'deploy', '--project', brand.id,
    '--only', 'hosting,functions,firestore:rules,firestore:indexes,storage',
    '--config', configName,
  ];
  console.log(`\n${dryRun ? 'Would deploy' : 'Deploying'} ${brand.name} (${brand.id})`);
  console.log(`  ${buildCommand}`);
  console.log(`  firebase ${deployArgs.join(' ')}`);
  if (dryRun) {
    completed.push(brand.id);
    continue;
  }

  try {
    run('npm', ['run', 'build:brand'], { ...process.env, BRAND: brand.id });
    const configPath = path.join(root, configName);
    try {
      fs.writeFileSync(configPath, `${JSON.stringify(firebaseConfigForBrand(originalFirebaseConfig, brand), null, 2)}\n`);
      run('firebase', deployArgs, { ...process.env, BRAND: brand.id });
    } finally {
      fs.rmSync(configPath, { force: true });
    }
    completed.push(brand.id);
  } catch (error) {
    failed = { brand: brand.id, error };
    break;
  }
}

console.log('\nDeploy summary');
console.log(`  ${dryRun ? 'Planned' : 'Completed'}: ${completed.length ? completed.join(', ') : 'none'}`);
if (failed) {
  console.error(`  Failed: ${failed.brand} - ${failed.error.message}`);
  process.exitCode = 1;
} else if (dryRun) {
  console.log('  Dry run only; no build or deploy command was executed.');
}
