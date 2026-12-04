export type BrandConfig = {
  id: string;
  name: string;
  basePath: string;
  tagline: string;
  heroMessage: string;
  heroDescription: string;
  aboutDescription: string;
  stats: { happyCustomers: string; uniqueDesigns: string };
  footerDescription: string;
  email: string;
  logo: string;
  favicon: string;
  receiptPrefix: string;
  features: { totd: boolean; customizer: boolean };
  firebase: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    storageBucket: string;
    messagingSenderId: string;
    appId: string;
  };
};

export function validateBrand(value: unknown, brandId: string): asserts value is BrandConfig {
  const brand = value as Partial<BrandConfig> | null;
  const missing: string[] = [];
  const requiredStrings = [
    'id', 'name', 'basePath', 'tagline', 'heroMessage', 'heroDescription',
    'aboutDescription', 'email', 'logo', 'favicon', 'receiptPrefix',
  ] as const;

  if (!brand || typeof brand !== 'object') throw new Error(`Brand "${brandId}" must contain a JSON object.`);
  for (const key of requiredStrings) {
    const item = brand[key];
    if (typeof item !== 'string' || !item.trim() || /\bTODO\b|<[^>]+>/.test(item)) missing.push(key);
  }
  for (const key of ['happyCustomers', 'uniqueDesigns'] as const) {
    const item = brand.stats?.[key];
    if (typeof item !== 'string' || !item.trim() || /\bTODO\b|<[^>]+>/.test(item)) missing.push(`stats.${key}`);
  }
  if (!brand.features || typeof brand.features.totd !== 'boolean' || typeof brand.features.customizer !== 'boolean') {
    missing.push('features.totd/customizer');
  }
  if (!brand.firebase || typeof brand.firebase !== 'object') missing.push('firebase');
  if (missing.length) throw new Error(`Brand "${brandId}" is incomplete. Fill: ${missing.join(', ')}.`);
  if (typeof brand.footerDescription !== 'string') {
    throw new Error(`Brand "${brandId}" is missing footerDescription.`);
  }
  if (brand.id !== brandId) throw new Error(`Brand id "${brand.id ?? ''}" does not match selected BRAND "${brandId}".`);
  if (!/^\/(?:[a-z0-9-]+(?:\/[a-z0-9-]+)*)?$/.test(brand.basePath!)) {
    throw new Error(`Brand "${brandId}" basePath must be / or a lowercase site path without a trailing slash.`);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(brand.email!)) {
    throw new Error(`Brand "${brandId}" email must be a valid email address.`);
  }
  for (const key of ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId'] as const) {
    if (typeof brand.firebase?.[key] !== 'string' || !brand.firebase[key].trim()) {
      throw new Error(`Brand "${brandId}" is missing Firebase config "${key}". Fill brand.json or set its VITE_FIREBASE_* environment variable.`);
    }
  }
  for (const key of ['logo', 'favicon'] as const) {
    if (brand[key] !== `${key}.png` && !new RegExp(`^${key}\\.[a-z0-9]+$`, 'i').test(brand[key]!)) {
      throw new Error(`Brand "${brandId}" ${key} must be a filename inside its brand folder.`);
    }
  }
}
