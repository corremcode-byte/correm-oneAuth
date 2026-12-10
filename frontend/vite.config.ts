/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { cspMetaTag } from './src/lib/csp.ts';

/**
 * Phase 7: strict CSP <meta> tag in the production build only (the dev
 * server needs inline scripts for hot reload). connect-src = the API origin
 * from VITE_API_BASE_URL at build time.
 */
function contentSecurityPolicy(): Plugin {
  let apiBaseUrl: string | undefined;
  return {
    name: 'oneauth-csp',
    apply: 'build',
    configResolved(config) {
      apiBaseUrl = loadEnv(config.mode, config.envDir ?? process.cwd(), 'VITE_').VITE_API_BASE_URL;
    },
    transformIndexHtml: {
      order: 'post',
      // Right after <meta charset> (the charset must stay first).
      handler: (html) =>
        html.replace(
          /(<meta charset="[^"]*"\s*\/?>)/i,
          (charset) => `${charset}\n    ${cspMetaTag(apiBaseUrl)}`,
        ),
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), contentSecurityPolicy()],
  server: {
    port: 5710,
    strictPort: true,
  },
  preview: {
    port: 5711,
    strictPort: true,
  },
  build: {
    sourcemap: false,
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
    css: false,
    env: {
      VITE_API_BASE_URL: 'http://api.test',
      VITE_API_TIMEOUT_MS: '10000',
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/main.tsx'],
    },
  },
});
