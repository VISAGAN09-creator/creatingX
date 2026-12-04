import { brand } from '../brand';

/**
 * Firebase Hosting serves the store at the domain root, while the custom
 * domain may mount it under this brand's base path.
 */
export function paymentApiPath(endpoint: string): string {
  const pathname = window.location.pathname;
  const isBaseMounted = brand.basePath !== '/' && (
    pathname === brand.basePath || pathname.startsWith(`${brand.basePath}/`)
  );

  return `${isBaseMounted ? `${brand.basePath}/api` : '/api'}${endpoint}`;
}
