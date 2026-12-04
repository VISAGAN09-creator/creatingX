export function firebaseConfigForBrand(firebaseConfigText, brand) {
  const config = JSON.parse(firebaseConfigText);
  const rewrites = config.hosting.rewrites || [];
  const retained = rewrites.filter((rewrite) => !(rewrite.function === 'api'
    && (rewrite.source === '/api/**' || rewrite.source.endsWith('/api/**'))));
  const basePath = brand.basePath === '/' ? '' : brand.basePath.replace(/\/$/, '');
  const apiRewrites = [
    ...(basePath ? [{ source: `${basePath}/api/**`, function: 'api' }] : []),
    { source: '/api/**', function: 'api' },
  ];
  const fallbackIndex = retained.findIndex((rewrite) => rewrite.source === '**');
  retained.splice(fallbackIndex < 0 ? retained.length : fallbackIndex, 0, ...apiRewrites);
  config.hosting.rewrites = retained;
  return config;
}
