/// <reference types="vitest/config" />
import { readFileSync, writeFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import { CSP } from './electron/csp.mjs';

// Cross-origin isolation lets the in-browser model use multiple CPU threads.
// "credentialless" keeps the model download (a CORS fetch) working.
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

// Production builds carry a Content Security Policy (electron/csp.mjs): in a <meta> tag for the website's first visit,
// as a header from vite preview, and written into the built service worker, which adds it to every response.

const csp = (): Plugin => ({
  name: 'lumen-csp',
  apply: 'build',
  transformIndexHtml: (html) => html.replace('<head>', `<head>\n<meta http-equiv="Content-Security-Policy" content="${CSP}">`),
  writeBundle({ dir }) {
    const sw = `${dir}/sw.js`;
    const code = readFileSync(sw, 'utf8');
    if (!code.includes("'__LUMEN_CSP__'")) throw new Error('sw.js: the CSP placeholder is missing');
    writeFileSync(sw, code.replace("'__LUMEN_CSP__'", JSON.stringify(CSP)));
  },
});

const version = JSON.parse(readFileSync('package.json', 'utf8')).version as string;

export default defineConfig({
  base: './',
  define: { __LUMEN_VERSION__: JSON.stringify(version) }, // shown in the settings menu
  plugins: [csp()],
  server: { headers },
  preview: { headers: { ...headers, 'Content-Security-Policy': CSP } },
  worker: { format: 'es' },
  build: { rollupOptions: { input: ['index.html', 'about.html', 'desktop.html'] } },
  optimizeDeps: { exclude: ['@huggingface/transformers'] },
  test: { include: ['src/**/*.test.ts'] }, // pro/ has its own tests (node --test)
});
