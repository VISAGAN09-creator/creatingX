const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const chrome = process.env.CHROME_BIN;

test(
  'ProductCreation handles HEIC/HEIF conversion, preview, replace/remove, upload, and public rendering in Chrome',
  { skip: !chrome && 'Set CHROME_BIN to run the browser fixture' },
  async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'varataaa-heic-'));
    try {
      const script = await require('esbuild').build({
        stdin: { contents: fixture, resolveDir: path.resolve(__dirname, '..'), loader: 'jsx' },
        bundle: true,
        write: false,
        jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env': '{}' },
        plugins: [
          {
            name: 'fixture-firebase-and-heic',
            setup(build) {
              build.onResolve({ filter: /^(\.\.\/lib|\.)\/firebase$/ }, () => ({
                path: 'firebase-mock',
                namespace: 'fixture',
              }));
              build.onResolve({ filter: /^firebase\/storage$/ }, () => ({
                path: 'firebase-storage-mock',
                namespace: 'fixture',
              }));
              build.onResolve({ filter: /^heic-to\/csp$/ }, () => ({
                path: 'heic-to-csp-mock',
                namespace: 'fixture-heic',
              }));
              build.onLoad({ filter: /^firebase-mock$/, namespace: 'fixture' }, () => ({
                contents: `
                  export const auth = { currentUser: { uid: 'admin-1', getIdToken: async () => 'fixture-token' } };
                  export const storage = { __bucket: 'ecommerce-f1448.firebasestorage.app' };
                  export const db = {};
                `,
              }));
              build.onLoad({ filter: /^firebase-storage-mock$/, namespace: 'fixture' }, () => ({
                contents: `
                  export function getStorage() { return { __bucket: 'ecommerce-f1448.firebasestorage.app' }; }
                  export function ref(storage, path) { return { storage, fullPath: path }; }
                  export function uploadBytesResumable(storageRef, file, metadata) {
                    window.__uploadedFiles = window.__uploadedFiles || [];
                    window.__uploadedFiles.push({
                      path: storageRef.fullPath,
                      name: file.name,
                      size: file.size,
                      fileType: file.type,
                      contentType: metadata?.contentType,
                      file,
                    });
                    return {
                      on(event, onProgress, onError, onComplete) {
                        Promise.resolve().then(() => {
                          onProgress({ bytesTransferred: file.size, totalBytes: file.size });
                          onComplete();
                        });
                      },
                      snapshot: { ref: storageRef },
                    };
                  }
                  export async function getDownloadURL(storageRef) {
                    const url = 'https://firebasestorage.googleapis.com/v0/b/ecommerce-f1448.firebasestorage.app/o/' + encodeURIComponent(storageRef.fullPath) + '?alt=media&token=fixture-token';
                    return url;
                  }
                `,
              }));
              build.onLoad({ filter: /^heic-to-csp-mock$/, namespace: 'fixture-heic' }, () => ({
                contents: `
                  export async function heicTo({ blob, type, quality }) {
                    window.__heicCalls = (window.__heicCalls || 0) + 1;
                    const header = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
                    const brand = String.fromCharCode(header[8], header[9], header[10], header[11]);
                    if (window.__failNextHeic || brand === 'badh') {
                      window.__failNextHeic = false;
                      throw new Error('Corrupt HEVC frame');
                    }
                    // Render an upright portrait image (80x120) so orientation/dimensions are preserved and verifiable.
                    const canvas = document.createElement('canvas');
                    canvas.width = 80;
                    canvas.height = 120;
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#111111';
                    ctx.fillRect(0, 0, 80, 120);
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(10, 10, 60, 40);
                    return await new Promise((resolve, reject) => {
                      canvas.toBlob((out) => (out ? resolve(out) : reject(new Error('toBlob failed'))), type, quality);
                    });
                  }
                `,
              }));
            },
          },
        ],
      });

      const file = path.join(dir, 'screen.html');
      fs.writeFileSync(
        file,
        '<div id="root"></div><output></output><script>' +
          script.outputFiles[0].text.replaceAll('</script', '<\\/script') +
          '</script>',
      );
      const { stdout } = await promisify(execFile)(
        chrome,
        [
          '--headless',
          '--disable-gpu',
          '--disable-background-networking',
          '--no-first-run',
          '--user-data-dir=' + path.join(dir, 'profile'),
          '--virtual-time-budget=12000',
          '--dump-dom',
          pathToFileURL(file).href,
        ],
        { timeout: 35000, maxBuffer: 8000000, windowsHide: true },
      );
      assert.equal(stdout.match(/<output[^>]*>([^<]*)<\/output>/)?.[1], 'passed', stdout.slice(-1500));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

test(
  'real heic-to/csp runtime loads in Chrome and fails cleanly on malformed HEIC input',
  { skip: !chrome && 'Set CHROME_BIN to run the browser fixture' },
  async () => {
    const http = require('node:http');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'varataaa-heic-real-'));
    let server;
    let releaseHold;
    try {
      const script = await require('esbuild').build({
        stdin: {
          contents: `
            import { prepareProductImageFile } from './src/utils/productImageUpload';
            const hold = fetch('/hold').catch(() => {});
            async function run() {
              const ftyp = new Uint8Array(32);
              ftyp[3] = 24;
              ftyp.set([0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0, 0x6d, 0x69, 0x66, 0x31, 0x68, 0x65, 0x69, 0x63], 4);
              const badHeic = new File([ftyp], 'malformed.heic', { type: '' });
              let message = '';
              try {
                await prepareProductImageFile(badHeic);
              } catch (err) {
                message = err instanceof Error ? err.message : String(err);
              }
              if (!message.includes('Failed to decode HEIC/HEIF image')) {
                throw new Error('Unexpected error from real heic-to/csp: ' + message);
              }
            }
            run()
              .then(() => { document.querySelector('output').textContent = 'passed'; })
              .catch((err) => { document.querySelector('output').textContent = 'failed: ' + (err?.stack || err); })
              .finally(() => fetch('/done').catch(() => {}));
          `,
          resolveDir: path.resolve(__dirname, '..'),
          loader: 'js',
        },
        bundle: true,
        write: false,
        format: 'iife',
        define: { 'process.env.NODE_ENV': '"production"' },
      });

      const html =
        '<!doctype html><meta charset="utf-8"><output></output><script>' +
        script.outputFiles[0].text.replaceAll('</script', '<\\/script') +
        '</script>';
      server = http.createServer((req, res) => {
        if (req.url === '/hold') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          releaseHold = () => { if (!res.writableEnded) res.end('ok'); };
          setTimeout(releaseHold, 15000).unref();
          return;
        }
        if (req.url === '/done') {
          if (releaseHold) releaseHold();
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('ok');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const url = `http://127.0.0.1:${server.address().port}/`;
      const { stdout } = await promisify(execFile)(
        chrome,
        [
          '--headless',
          '--disable-gpu',
          '--disable-background-networking',
          '--no-first-run',
          '--user-data-dir=' + path.join(dir, 'profile'),
          '--virtual-time-budget=12000',
          '--dump-dom',
          url,
        ],
        { timeout: 35000, maxBuffer: 16000000, windowsHide: true },
      );
      assert.equal(stdout.match(/<output[^>]*>([^<]*)<\/output>/)?.[1], 'passed', stdout.slice(-1500));
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ProductCreation } from './src/components/ProductCreation';
import { SmartImage } from './src/components/SmartImage';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function check(ok, msg) { if (!ok) throw new Error(msg); }
async function waitFor(predicate, label, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await sleep(25);
  }
  throw new Error('Timed out waiting for: ' + label);
}

const revokedUrls = [];
const originalRevoke = URL.revokeObjectURL.bind(URL);
URL.revokeObjectURL = (url) => {
  revokedUrls.push(url);
  originalRevoke(url);
};

let savedProductPayload = null;
window.fetch = async (url, init) => {
  if (String(url).includes('/admin/product-collections')) {
    return Response.json({ success: true, collections: ['products', 'TOTD'] });
  }
  if (String(url).includes('/admin/products') && init?.method === 'POST') {
    savedProductPayload = JSON.parse(init.body);
    return Response.json({ success: true, productId: 'products-' + savedProductPayload.documentId });
  }
  return Response.json({ success: false }, { status: 404 });
};

function makeFtypBytes(majorBrand, compatibleBrands = []) {
  const boxSize = 16 + compatibleBrands.length * 4;
  const bytes = new Uint8Array(boxSize + 8);
  bytes[3] = boxSize;
  bytes.set([0x66, 0x74, 0x79, 0x70], 4);
  for (let i = 0; i < 4; i++) bytes[8 + i] = majorBrand.charCodeAt(i);
  compatibleBrands.forEach((brand, idx) => {
    for (let i = 0; i < 4; i++) bytes[16 + idx * 4 + i] = brand.charCodeAt(i);
  });
  return bytes;
}

async function makeRealPngFile(name) {
  const canvas = document.createElement('canvas');
  canvas.width = 40;
  canvas.height = 40;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#cc3300';
  ctx.fillRect(0, 0, 40, 40);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return new File([blob], name, { type: 'image/png' });
}

function setInputFiles(input, files) {
  const dt = new DataTransfer();
  files.forEach((file) => dt.items.add(file));
  Object.defineProperty(input, 'files', { value: dt.files, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function setInputValue(el, value) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

createRoot(document.querySelector('#root')).render(
  <ProductCreation
    adminEmail="admin@varataaa.test"
    onSignOut={async () => {}}
    onExit={() => {}}
    onOpenInventory={() => {}}
    onOpenOrders={() => {}}
    onOpenStocks={() => {}}
  />
);

async function run() {
  await sleep(200);
  const fileInputs = document.querySelectorAll('input[type="file"]');
  check(fileInputs.length === 2, 'Expected main and replace file inputs');
  const mainInput = fileInputs[0];
  const replaceInput = fileInputs[1];
  const accept = mainInput.getAttribute('accept') || '';
  check(accept.includes('.heic') && accept.includes('.heif') && accept.includes('image/heic') && accept.includes('image/heif'), 'accept attribute missing HEIC/HEIF: ' + accept);

  // 1. Corrupted .heic file should be rejected with clear alert
  const invalidHeic = new File(['bad-bytes'], 'corrupt.heic', { type: '' });
  setInputFiles(mainInput, [invalidHeic]);
  await waitFor(() => document.querySelector('[role="alert"]'), 'corrupt HEIC alert');
  check(document.querySelector('[role="alert"]')?.textContent.includes('Invalid or corrupted HEIC/HEIF'), 'Expected corrupt HEIC error');

  // 2. Valid .heic (with empty MIME), valid .heif, and valid .png
  const heicFile = new File([makeFtypBytes('heic', ['mif1', 'heic'])], 'front-look.HEIC', { type: '' });
  const heifFile = new File([makeFtypBytes('mif1', ['mif1'])], 'back-look.heif', { type: 'image/heif' });
  const pngFile = await makeRealPngFile('detail.png');
  setInputFiles(mainInput, [heicFile, heifFile, pngFile]);
  await sleep(10);
  check(Boolean(document.querySelector('[role="status"]')), 'Expected processing/loading status indicator during HEIC conversion');
  await waitFor(() => !document.querySelector('[role="status"]') && document.querySelectorAll('img[alt="Selected product preview"]').length === 3, '3 converted previews');

  check(window.__heicCalls === 2, 'Expected 2 HEIC conversions, got ' + window.__heicCalls + ' (alert: ' + (document.querySelector('[role="alert"]')?.textContent || 'none') + ')');
  const previews = [...document.querySelectorAll('img[alt="Selected product preview"]')];
  check(previews.length === 3, 'Expected 3 previews, got ' + previews.length);
  await Promise.all(previews.map((img) => new Promise((resolve, reject) => {
    if (img.complete && img.naturalWidth > 0) return resolve();
    img.onload = resolve;
    img.onerror = () => reject(new Error('Preview failed to load: ' + img.src));
  })));
  check(previews[0].naturalWidth === 80 && previews[0].naturalHeight === 120, 'Portrait orientation dimensions lost');

  // 3. Replace second image and remove third image -> verify object URL cleanup
  const beforeRevokeCount = revokedUrls.length;
  const replaceButtons = [...document.querySelectorAll('button[aria-label="Replace image"]')];
  replaceButtons[1].click();
  const replacementHeic = new File([makeFtypBytes('heic', ['heic'])], 'replaced.heic', { type: 'image/heic' });
  setInputFiles(replaceInput, [replacementHeic]);
  await waitFor(() => !document.querySelector('[role="status"]') && document.body.innerText.includes('replaced.jpg'), 'replacement preview');
  check(revokedUrls.length > beforeRevokeCount, 'Expected old preview URL to be revoked on replace');

  const removeButtons = [...document.querySelectorAll('button[aria-label="Remove image"]')];
  removeButtons[2].click();
  await sleep(50);
  check(document.querySelectorAll('img[alt="Selected product preview"]').length === 2, 'Expected 2 images after removal');

  // 4. Fill product metadata and submit -> verify Storage upload & Firestore payload
  const nameInput = [...document.querySelectorAll('label')].find((l) => l.textContent.includes('Product name')).querySelector('input');
  const priceInput = [...document.querySelectorAll('label')].find((l) => l.textContent.includes('Price (INR)')).querySelector('input');
  setInputValue(nameInput, 'Liquid Metal Tee');
  setInputValue(priceInput, '1499');

  const collectionCheckbox = [...document.querySelectorAll('label')].find((l) => l.textContent.trim() === 'products').querySelector('input[type="checkbox"]');
  collectionCheckbox.click();
  const sizeCheckbox = [...document.querySelectorAll('label')].find((l) => l.textContent.trim() === 'M').querySelector('input[type="checkbox"]');
  sizeCheckbox.click();
  await sleep(50);
  const stockInput = document.querySelector('input[aria-label="Size Configuration M stock"]');
  setInputValue(stockInput, '12');

  const submitBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Upload Images & Save Product'));
  submitBtn.click();
  await waitFor(() => savedProductPayload && window.__uploadedFiles?.length === 2, 'product upload and save');

  check(window.__uploadedFiles?.length === 2, 'Expected 2 Storage uploads');
  check(window.__uploadedFiles[0].path.endsWith('01-front-look.jpg'), 'Unexpected path: ' + window.__uploadedFiles[0].path);
  check(window.__uploadedFiles[0].contentType === 'image/jpeg', 'Expected image/jpeg contentType');
  check(window.__uploadedFiles[1].path.endsWith('02-replaced.jpg'), 'Unexpected path 2: ' + window.__uploadedFiles[1].path);
  check(savedProductPayload?.imageUrls?.[0]?.includes('01-front-look.jpg'), 'Expected imageUrls[0] Storage URL in createProduct payload');
  check(savedProductPayload?.imageUrls?.length === 2, 'Expected 2 imageUrls in createProduct payload');

  // 5. Render converted uploaded image via SmartImage (public storefront rendering)
  const uploadedDataUrl = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(window.__uploadedFiles[0].file);
  });
  const publicHost = document.createElement('div');
  document.body.appendChild(publicHost);
  createRoot(publicHost).render(<SmartImage src={uploadedDataUrl} alt="Liquid Metal Tee" />);
  await sleep(100);
  const publicImg = publicHost.querySelector('img');
  check(publicImg && publicImg.complete && publicImg.naturalWidth === 80 && publicImg.naturalHeight === 120, 'Public SmartImage failed to render converted upload');
}

run()
  .then(() => { document.querySelector('output').textContent = 'passed'; })
  .catch((err) => { document.querySelector('output').textContent = 'failed: ' + (err?.stack || err); });
`;
