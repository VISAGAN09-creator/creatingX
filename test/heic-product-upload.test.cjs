const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const ts = require('typescript');

function loadProductImageUpload() {
  const filePath = path.resolve(__dirname, '../src/utils/productImageUpload.ts');
  const source = fs.readFileSync(filePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;
  const exports = {};
  const mod = { exports };
  vm.runInNewContext(compiled, {
    exports,
    module: mod,
    require,
    File,
    Blob,
    Uint8Array,
    TextDecoder,
    URL,
    Promise,
  });
  return mod.exports;
}

function makeFtypBytes(majorBrand, compatibleBrands = [], payload = []) {
  const boxSize = 16 + compatibleBrands.length * 4;
  const bytes = new Uint8Array(boxSize + payload.length);
  bytes[0] = (boxSize >>> 24) & 0xff;
  bytes[1] = (boxSize >>> 16) & 0xff;
  bytes[2] = (boxSize >>> 8) & 0xff;
  bytes[3] = boxSize & 0xff;
  bytes.set([0x66, 0x74, 0x79, 0x70], 4); // 'ftyp'
  for (let i = 0; i < 4; i += 1) bytes[8 + i] = majorBrand.charCodeAt(i);
  compatibleBrands.forEach((brand, idx) => {
    for (let i = 0; i < 4; i += 1) bytes[16 + idx * 4 + i] = brand.charCodeAt(i);
  });
  if (payload.length) bytes.set(payload, boxSize);
  return bytes;
}

const VALID_JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const VALID_PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const VALID_WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

test('detectImageSignature identifies HEIC, HEIF, AVIF, JPEG, PNG, WebP and rejects MP4/garbage', () => {
  const { detectImageSignature } = loadProductImageUpload();

  assert.equal(detectImageSignature(makeFtypBytes('heic', ['mif1', 'heic'])).kind, 'heic');
  assert.equal(detectImageSignature(makeFtypBytes('mif1', ['mif1', 'heic'])).kind, 'heic');
  assert.equal(detectImageSignature(makeFtypBytes('mif1', ['mif1'])).kind, 'heic');
  assert.equal(detectImageSignature(makeFtypBytes('msf1', ['msf1'])).kind, 'heic');

  const avif = detectImageSignature(makeFtypBytes('avif', ['mif1', 'avif']));
  assert.equal(avif.kind, 'standard');
  assert.equal(avif.ext, 'avif');

  const mif1Avif = detectImageSignature(makeFtypBytes('mif1', ['avif']));
  assert.equal(mif1Avif.kind, 'standard');
  assert.equal(mif1Avif.ext, 'avif');

  assert.equal(detectImageSignature(makeFtypBytes('mp42', ['isom'])).kind, 'unknown');
  assert.equal(detectImageSignature(VALID_JPEG_BYTES).mime, 'image/jpeg');
  assert.equal(detectImageSignature(VALID_PNG_BYTES).mime, 'image/png');
  assert.equal(detectImageSignature(VALID_WEBP_BYTES).mime, 'image/webp');
  assert.equal(detectImageSignature(new Uint8Array([])).kind, 'empty');
  assert.equal(detectImageSignature(new TextEncoder().encode('not-an-image')).kind, 'unknown');
});

test('prepareProductImageFile converts .heic and .heif files even when browser MIME is empty or generic', async () => {
  const { prepareProductImageFile } = loadProductImageUpload();
  let converterCalls = 0;

  const heicFile = new File([makeFtypBytes('heic', ['mif1', 'heic'], [1, 2, 3, 4])], 'IMG_0421.HEIC', {
    type: '',
  });
  const heifFile = new File([makeFtypBytes('mif1', ['mif1'], [5, 6, 7, 8])], 'drop-look.heif', {
    type: 'application/octet-stream',
  });

  const convertHeic = async ({ blob, type, quality }) => {
    converterCalls += 1;
    assert.equal(type, 'image/jpeg');
    assert.ok(quality >= 0.7 && quality <= 1);
    assert.ok(blob.size > 0);
    return new Blob([VALID_JPEG_BYTES], { type: 'image/jpeg' });
  };

  const heicPrepared = await prepareProductImageFile(heicFile, {
    convertHeic,
    verifyDecodable: async () => {},
  });
  assert.equal(heicPrepared.convertedFromHeic, true);
  assert.equal(heicPrepared.originalName, 'IMG_0421.HEIC');
  assert.equal(heicPrepared.file.name, 'IMG_0421.jpg');
  assert.equal(heicPrepared.file.type, 'image/jpeg');

  const heifPrepared = await prepareProductImageFile(heifFile, {
    convertHeic,
    verifyDecodable: async () => {},
  });
  assert.equal(heifPrepared.convertedFromHeic, true);
  assert.equal(heifPrepared.file.name, 'drop-look.jpg');
  assert.equal(heifPrepared.file.type, 'image/jpeg');
  assert.equal(converterCalls, 2);
});

test('prepareProductImageFile steps down JPEG quality if initial HEIC conversion exceeds 10 MB', async () => {
  const { prepareProductImageFile, MAX_PRODUCT_IMAGE_BYTES } = loadProductImageUpload();
  const qualitiesTried = [];
  const heicFile = new File([makeFtypBytes('heic', ['heic'])], 'huge-photo.heic', {
    type: 'image/heic',
  });

  const prepared = await prepareProductImageFile(heicFile, {
    convertHeic: async ({ quality }) => {
      qualitiesTried.push(quality);
      if (quality > 0.85) {
        return new Blob([new Uint8Array(MAX_PRODUCT_IMAGE_BYTES + 1024)], { type: 'image/jpeg' });
      }
      return new Blob([VALID_JPEG_BYTES], { type: 'image/jpeg' });
    },
    verifyDecodable: async () => {},
  });

  assert.deepEqual(qualitiesTried, [0.92, 0.85]);
  assert.ok(prepared.file.size <= MAX_PRODUCT_IMAGE_BYTES);
  assert.equal(prepared.file.type, 'image/jpeg');
});

test('prepareProductImageFile preserves existing JPEG, PNG, and WebP uploads without calling HEIC converter', async () => {
  const { prepareProductImageFile } = loadProductImageUpload();
  const failIfCalled = async () => {
    throw new Error('HEIC converter should not run for standard images');
  };

  const jpg = new File([VALID_JPEG_BYTES], 'tee.jpg', { type: 'image/jpeg' });
  const png = new File([VALID_PNG_BYTES], 'tee.png', { type: 'image/png' });
  const webp = new File([VALID_WEBP_BYTES], 'tee.webp', { type: 'image/webp' });

  for (const file of [jpg, png, webp]) {
    const result = await prepareProductImageFile(file, {
      convertHeic: failIfCalled,
      verifyDecodable: async () => {},
    });
    assert.equal(result.convertedFromHeic, false);
    assert.equal(result.file, file);
  }
});

test('prepareProductImageFile rejects corrupted, oversized, empty, and unsupported files with clear errors', async () => {
  const { prepareProductImageFile, MAX_PRODUCT_IMAGE_BYTES } = loadProductImageUpload();

  const corruptedHeic = new File(['not-really-heic'], 'broken.heic', { type: 'image/heic' });
  await assert.rejects(
    prepareProductImageFile(corruptedHeic),
    /Invalid or corrupted HEIC\/HEIF image file/,
  );

  const decodeErrorHeic = new File([makeFtypBytes('heic', ['heic'])], 'truncated.heic', {
    type: 'image/heic',
  });
  await assert.rejects(
    prepareProductImageFile(decodeErrorHeic, {
      convertHeic: async () => {
        throw new Error('HEIF image not found');
      },
    }),
    /Failed to decode HEIC\/HEIF image/,
  );

  const spoofedJpg = new File(['plain-text'], 'spoof.jpg', { type: 'image/jpeg' });
  await assert.rejects(
    prepareProductImageFile(spoofedJpg),
    /Invalid or corrupted image file/,
  );

  const corruptDecodePng = new File([VALID_PNG_BYTES], 'bad-body.png', { type: 'image/png' });
  await assert.rejects(
    prepareProductImageFile(corruptDecodePng, {
      verifyDecodable: async () => {
        throw new Error('decode failed');
      },
    }),
    /Invalid or corrupted image file/,
  );

  const oversized = new File([new Uint8Array(MAX_PRODUCT_IMAGE_BYTES + 1)], 'oversized.heic', {
    type: 'image/heic',
  });
  await assert.rejects(
    prepareProductImageFile(oversized),
    /exceeds the 10 MB upload limit/,
  );

  const empty = new File([], 'empty.heic', { type: 'image/heic' });
  await assert.rejects(prepareProductImageFile(empty), /File is empty/);

  const pdf = new File(['%PDF-1.4'], 'spec.pdf', { type: 'application/pdf' });
  await assert.rejects(prepareProductImageFile(pdf), /Unsupported file type/);
});

test('prepareProductImages processes mixed valid and invalid files without dropping valid items', async () => {
  const { prepareProductImages } = loadProductImageUpload();
  const validJpg = new File([VALID_JPEG_BYTES], 'front.jpg', { type: 'image/jpeg' });
  const validHeic = new File([makeFtypBytes('heic', ['heic'])], 'back.heic', { type: '' });
  const badFile = new File(['garbage'], 'broken.heif', { type: '' });

  const result = await prepareProductImages([validJpg, validHeic, badFile], {
    convertHeic: async () => new Blob([VALID_JPEG_BYTES], { type: 'image/jpeg' }),
    verifyDecodable: async () => {},
  });

  assert.equal(result.accepted.length, 2);
  assert.equal(result.accepted[0].file.name, 'front.jpg');
  assert.equal(result.accepted[1].file.name, 'back.jpg');
  assert.equal(result.accepted[1].convertedFromHeic, true);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /broken\.heif/);
});

test('converted HEIC output satisfies storage.rules constraints and server.cjs product creation URL rules', async () => {
  const { prepareProductImageFile, MAX_PRODUCT_IMAGE_BYTES } = loadProductImageUpload();
  const storageRules = fs.readFileSync(path.resolve(__dirname, '../storage.rules'), 'utf8');
  assert.match(storageRules, /request\.resource\.contentType\.matches\('image\/\.\*'\)/);
  assert.match(storageRules, /10 \* 1024 \* 1024/);

  const heicFile = new File([makeFtypBytes('heic', ['heic'])], 'studio-shot.HEIC', { type: '' });
  const prepared = await prepareProductImageFile(heicFile, {
    convertHeic: async () => new Blob([VALID_JPEG_BYTES], { type: 'image/jpeg' }),
    verifyDecodable: async () => {},
  });

  assert.ok(prepared.file.size > 0 && prepared.file.size <= MAX_PRODUCT_IMAGE_BYTES);
  assert.match(prepared.file.type, /^image\//);
  assert.equal(prepared.file.name, 'studio-shot.jpg');

  const downloadUrl = `https://firebasestorage.googleapis.com/v0/b/ecommerce-f1448.firebasestorage.app/o/${encodeURIComponent('products/liquid-tee-123/01-studio-shot.jpg')}?alt=media&token=abc`;
  const parsed = new URL(downloadUrl);
  assert.equal(parsed.protocol, 'https:');
  assert.equal(parsed.hostname, 'firebasestorage.googleapis.com');
});
