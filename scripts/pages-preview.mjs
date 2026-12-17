// Serves dist/ the way GitHub Pages does: under a /<repository>/ path, and with no way to set response headers
// (so cross-origin isolation has to come from the service worker). `vite preview` serves at the root and adds the
// headers itself, which hides both differences.   node scripts/pages-preview.mjs [port] [repository]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const port = +(process.argv[2] ?? 4174), base = `/${process.argv[3] ?? 'lumen'}/`;
const dist = new URL('../dist/', import.meta.url);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (!path.startsWith(base)) { res.writeHead(404).end('Not found (GitHub Pages serves a project site only under its repository name)'); return; }
  const rel = normalize(path.slice(base.length) || 'index.html').replace(/^(\.\.[/\\])+/, '');
  try {
    const body = await readFile(new URL(join('.', rel).replaceAll('\\', '/'), dist));
    res.writeHead(200, { 'Content-Type': TYPES[extname(rel)] ?? 'application/octet-stream', 'Cache-Control': 'max-age=600' }).end(body);
  } catch { res.writeHead(404).end('Not found'); }
}).listen(port, () => console.log(`Serving dist/ as GitHub Pages would at http://localhost:${port}${base}`));
