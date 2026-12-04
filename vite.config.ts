import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { validateBrand } from './src/brand/types';

const root = path.dirname(fileURLToPath(import.meta.url));
const firebaseEnvKeys = {
  apiKey: 'VITE_FIREBASE_API_KEY',
  authDomain: 'VITE_FIREBASE_AUTH_DOMAIN',
  projectId: 'VITE_FIREBASE_PROJECT_ID',
  storageBucket: 'VITE_FIREBASE_STORAGE_BUCKET',
  messagingSenderId: 'VITE_FIREBASE_MESSAGING_SENDER_ID',
  appId: 'VITE_FIREBASE_APP_ID',
} as const;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
}

function brandAssetsPlugin(brandDir: string, files: string[], faviconPath: string): Plugin {
  return {
    name: 'brand-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = new URL(req.url || '/', 'http://vite').pathname;
        const file = files.find((candidate) => pathname === `/${candidate}` || pathname === `${faviconPath}/${candidate}`);
        if (!file) return next();
        res.setHeader('Content-Type', file.endsWith('.png') ? 'image/png' : 'application/octet-stream');
        res.end(fs.readFileSync(path.join(brandDir, file)));
      });
    },
    generateBundle() {
      for (const file of files) {
        this.emitFile({ type: 'asset', fileName: file, source: fs.readFileSync(path.join(brandDir, file)) });
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const brandId = process.env.BRAND || 'varataaa';
  if (!/^[a-z0-9_][a-z0-9_-]*$/.test(brandId)) throw new Error(`Invalid BRAND "${brandId}".`);
  const brandDir = path.join(root, 'brands', brandId);
  const brandFile = path.join(brandDir, 'brand.json');
  if (!fs.existsSync(brandFile)) throw new Error(`Unknown BRAND "${brandId}". Expected ${path.relative(root, brandFile)}.`);

  const env = loadEnv(mode, root, 'VITE_');
  const brand = JSON.parse(fs.readFileSync(brandFile, 'utf8'));
  if (!brand || typeof brand !== 'object' || Array.isArray(brand)) {
    throw new Error(`Brand "${brandId}" must contain a JSON object.`);
  }
  if (!brand.firebase || typeof brand.firebase !== 'object' || Array.isArray(brand.firebase)) brand.firebase = {};
  for (const [field, envKey] of Object.entries(firebaseEnvKeys)) {
    brand.firebase[field] = brand.firebase?.[field] || env[envKey] || '';
  }
  validateBrand(brand, brandId);
  for (const file of [brand.logo, brand.favicon]) {
    if (!fs.existsSync(path.join(brandDir, file))) throw new Error(`Brand "${brandId}" is missing asset "${file}".`);
  }

  const base = brand.basePath === '/' ? '/' : `${brand.basePath}/`;
  const route = brand.basePath === '/' ? '/api' : `${brand.basePath}/api`;
  const description = `${brand.name} custom print t-shirts with liquid metal aesthetics and futuristic streetwear energy.`;
  const title = `${brand.name} — Custom Print T-Shirts`;
  const brandAssets = [brand.logo, brand.favicon];

  return {
    root,
    base,
    plugins: [
      react(),
      brandAssetsPlugin(brandDir, Array.from(new Set(brandAssets)), brand.basePath === '/' ? '' : brand.basePath),
      {
        name: 'brand-html',
        transformIndexHtml(html: string) {
          return html
            .split('__BRAND_TITLE__').join(escapeHtml(title))
            .split('__BRAND_DESCRIPTION__').join(escapeHtml(description))
            .split('__BRAND_FAVICON__').join(`${base}${brand.favicon}`);
        },
      },
    ],
    resolve: { alias: { '@brand': brandDir } },
    define: { __BRAND__: JSON.stringify(brand) },
    server: {
      proxy: {
        '/api': { target: 'http://localhost:5000', changeOrigin: true, secure: false },
        ...(brand.basePath === '/' ? {} : {
          [route]: {
            target: 'http://localhost:5000',
            changeOrigin: true,
            secure: false,
            rewrite: (requestPath: string) => requestPath.replace(new RegExp(`^${brand.basePath}`), ''),
          },
        }),
      },
    },
  };
});
