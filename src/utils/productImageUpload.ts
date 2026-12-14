export const MAX_PRODUCT_IMAGE_BYTES = 10 * 1024 * 1024;
export const PRODUCT_IMAGE_ACCEPT = 'image/*,.heic,.heif,image/heic,image/heif';

const HEIC_MIME_TYPES = new Set([
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
  'image/x-heic',
  'image/x-heif',
]);

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);
const HEIF_CONTAINER_BRANDS = new Set(['mif1', 'msf1']);
const KNOWN_IMAGE_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'avif',
  'bmp',
  'svg',
  'ico',
  'tif',
  'tiff',
  'heic',
  'heif',
]);
const HEIC_JPEG_QUALITIES = [0.92, 0.85, 0.78, 0.7];

export type DetectedImageFormat =
  | { kind: 'heic'; ext: 'heic' | 'heif'; mime: 'image/heic' | 'image/heif' }
  | { kind: 'standard'; ext: string; mime: string }
  | { kind: 'empty' }
  | { kind: 'unknown' };

export type HeicConverter = (options: {
  blob: Blob;
  type: 'image/jpeg';
  quality: number;
}) => Promise<Blob>;

export type PrepareProductImageOptions = {
  convertHeic?: HeicConverter;
  verifyDecodable?: (blob: Blob, ext: string) => Promise<void>;
};

export type PreparedProductImage = {
  file: File;
  convertedFromHeic: boolean;
  originalName: string;
};

export type PreparedProductImagesResult = {
  accepted: PreparedProductImage[];
  errors: string[];
};

function asciiSlice(bytes: Uint8Array, start: number, end: number): string {
  let result = '';
  for (let i = start; i < end && i < bytes.length; i += 1) {
    result += String.fromCharCode(bytes[i]);
  }
  return result;
}

function fileExtensionLower(name: string): string {
  const matched = /\.([a-z0-9]+)$/i.exec(name.trim());
  return matched ? matched[1].toLowerCase() : '';
}

function hasHeicMetadata(file: Pick<File, 'name' | 'type'>): boolean {
  const ext = fileExtensionLower(file.name);
  const mime = file.type.trim().toLowerCase();
  return ext === 'heic' || ext === 'heif' || HEIC_MIME_TYPES.has(mime);
}

/**
 * Inspect leading file bytes to verify actual image container signatures rather
 * than trusting browser-provided MIME types alone.
 */
export function detectImageSignature(bytes: Uint8Array): DetectedImageFormat {
  if (bytes.length === 0) return { kind: 'empty' };

  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: 'standard', ext: 'jpg', mime: 'image/jpeg' };
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { kind: 'standard', ext: 'png', mime: 'image/png' };
  }

  const header6 = asciiSlice(bytes, 0, 6);
  if (header6 === 'GIF87a' || header6 === 'GIF89a') {
    return { kind: 'standard', ext: 'gif', mime: 'image/gif' };
  }

  if (bytes.length >= 12 && asciiSlice(bytes, 0, 4) === 'RIFF' && asciiSlice(bytes, 8, 12) === 'WEBP') {
    return { kind: 'standard', ext: 'webp', mime: 'image/webp' };
  }

  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return { kind: 'standard', ext: 'bmp', mime: 'image/bmp' };
  }

  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) {
    return { kind: 'standard', ext: 'ico', mime: 'image/x-icon' };
  }

  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))
  ) {
    return { kind: 'standard', ext: 'tiff', mime: 'image/tiff' };
  }

  if (bytes.length >= 12 && asciiSlice(bytes, 4, 8) === 'ftyp') {
    const rawBoxSize =
      ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
    const boxLimit = rawBoxSize >= 16 ? Math.min(rawBoxSize, bytes.length) : bytes.length;
    const majorBrand = asciiSlice(bytes, 8, 12);
    const compatibleBrands: string[] = [];
    for (let offset = 16; offset + 4 <= boxLimit; offset += 4) {
      compatibleBrands.push(asciiSlice(bytes, offset, offset + 4));
    }

    if (majorBrand === 'avif' || majorBrand === 'avis') {
      return { kind: 'standard', ext: 'avif', mime: 'image/avif' };
    }

    if (HEIC_BRANDS.has(majorBrand) || compatibleBrands.some((brand) => HEIC_BRANDS.has(brand))) {
      return { kind: 'heic', ext: 'heic', mime: 'image/heic' };
    }

    if (HEIF_CONTAINER_BRANDS.has(majorBrand)) {
      if (compatibleBrands.includes('avif') || compatibleBrands.includes('avis')) {
        return { kind: 'standard', ext: 'avif', mime: 'image/avif' };
      }
      return { kind: 'heic', ext: 'heif', mime: 'image/heif' };
    }

    return { kind: 'unknown' };
  }

  const textStart = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, 512))
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  if (textStart.startsWith('<svg') || (textStart.startsWith('<?xml') && textStart.includes('<svg'))) {
    return { kind: 'standard', ext: 'svg', mime: 'image/svg+xml' };
  }

  return { kind: 'unknown' };
}

async function defaultConvertHeic({
  blob,
  type,
  quality,
}: {
  blob: Blob;
  type: 'image/jpeg';
  quality: number;
}): Promise<Blob> {
  const { heicTo } = await import('heic-to/csp');
  return heicTo({ blob, type, quality });
}

async function defaultVerifyDecodable(blob: Blob, ext: string): Promise<void> {
  if (ext === 'svg' || typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return;
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    await new Promise<void>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Image failed browser decode verification.'));
      img.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function convertHeicFileToJpeg(file: File, convertHeic: HeicConverter): Promise<File> {
  let converted: Blob | null = null;

  for (const quality of HEIC_JPEG_QUALITIES) {
    let candidate: Blob;
    try {
      candidate = await convertHeic({ blob: file, type: 'image/jpeg', quality });
    } catch (error) {
      const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
      throw new Error(
        detail
          ? `${file.name}: Failed to decode HEIC/HEIF image (${detail}). The file may be corrupted or unsupported.`
          : `${file.name}: Failed to decode HEIC/HEIF image. The file may be corrupted or unsupported.`,
      );
    }

    if (!candidate || candidate.size <= 0) {
      throw new Error(`${file.name}: HEIC/HEIF conversion produced an empty image.`);
    }

    converted = candidate;
    if (candidate.size <= MAX_PRODUCT_IMAGE_BYTES) {
      break;
    }
  }

  if (!converted || converted.size > MAX_PRODUCT_IMAGE_BYTES) {
    throw new Error(`${file.name}: Converted JPEG image exceeds the 10 MB upload limit.`);
  }

  const baseName = file.name.replace(/\.[^.]+$/, '').trim() || 'image';
  return new File([converted], `${baseName}.jpg`, {
    type: 'image/jpeg',
    lastModified: file.lastModified || Date.now(),
  });
}

/**
 * Validate a selected product image file and convert HEIC/HEIF images to
 * browser-compatible JPEG files before previewing or uploading to Storage.
 */
export async function prepareProductImageFile(
  file: File,
  options: PrepareProductImageOptions = {},
): Promise<PreparedProductImage> {
  const fileName = file.name || 'image';
  if (file.size <= 0) {
    throw new Error(`${fileName}: File is empty.`);
  }
  if (file.size > MAX_PRODUCT_IMAGE_BYTES) {
    throw new Error(`${fileName}: File exceeds the 10 MB upload limit.`);
  }

  const ext = fileExtensionLower(fileName);
  const mime = file.type.trim().toLowerCase();
  const isHeicInput = hasHeicMetadata(file);
  const isRecognizedInput = mime.startsWith('image/') || isHeicInput || KNOWN_IMAGE_EXTENSIONS.has(ext);

  if (!isRecognizedInput) {
    throw new Error(`${fileName}: Unsupported file type. Upload JPG, PNG, WEBP, HEIC, or HEIF images.`);
  }

  const headerBytes = new Uint8Array(await file.slice(0, 512).arrayBuffer());
  const detected = detectImageSignature(headerBytes);

  if (detected.kind === 'empty') {
    throw new Error(`${fileName}: File is empty.`);
  }
  if (detected.kind === 'unknown') {
    throw new Error(
      isHeicInput
        ? `${fileName}: Invalid or corrupted HEIC/HEIF image file.`
        : `${fileName}: Invalid or corrupted image file.`,
    );
  }

  if (detected.kind === 'heic') {
    const convertedFile = await convertHeicFileToJpeg(file, options.convertHeic ?? defaultConvertHeic);
    return {
      file: convertedFile,
      convertedFromHeic: true,
      originalName: fileName,
    };
  }

  const verifyDecodable = options.verifyDecodable ?? defaultVerifyDecodable;
  try {
    await verifyDecodable(file, detected.ext);
  } catch {
    throw new Error(`${fileName}: Invalid or corrupted image file.`);
  }

  const needsNormalizedMeta =
    !mime.startsWith('image/') ||
    HEIC_MIME_TYPES.has(mime) ||
    ext === 'heic' ||
    ext === 'heif';
  const normalizedName =
    (ext === 'heic' || ext === 'heif')
      ? `${fileName.replace(/\.[^.]+$/, '').trim() || 'image'}.${detected.ext}`
      : fileName;
  const normalizedFile = needsNormalizedMeta
    ? new File([file], normalizedName, {
        type: detected.mime,
        lastModified: file.lastModified || Date.now(),
      })
    : file;

  return {
    file: normalizedFile,
    convertedFromHeic: false,
    originalName: fileName,
  };
}

export async function prepareProductImages(
  files: FileList | File[],
  options: PrepareProductImageOptions = {},
): Promise<PreparedProductImagesResult> {
  const accepted: PreparedProductImage[] = [];
  const errors: string[] = [];

  for (const file of Array.from(files)) {
    try {
      accepted.push(await prepareProductImageFile(file, options));
    } catch (error) {
      errors.push(error instanceof Error ? error.message : `${file.name || 'Image'}: Unable to process image.`);
    }
  }

  return { accepted, errors };
}

export function isHeicOrHeifFile(file: Pick<File, 'name' | 'type'>): boolean {
  return hasHeicMetadata(file);
}
