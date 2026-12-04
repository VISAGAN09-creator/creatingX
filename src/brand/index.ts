import type { BrandConfig } from './types';

declare const __BRAND__: BrandConfig;

export const brand = __BRAND__;
export const brandAssetUrl = (file: string): string =>
  `${brand.basePath === '/' ? '' : brand.basePath}/${file}`;
