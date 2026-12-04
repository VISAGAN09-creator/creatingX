/// <reference types="vite/client" />

declare const __BRAND__: import('./brand/types').BrandConfig;

declare module '*.png' {
  const source: string;
  export default source;
}
