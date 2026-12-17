// Indexing speed in the real app: node scripts/bench-index.mjs <base url> <label> [gpu]
// Indexes test-photos/bench (200 photos: 59 camera-roll JPEGs, 141 screenshots) into an empty library, after a warm-up
// that downloads the models. Run with `npm run dev` (or another server) at <base url>. test-photos/bench (gitignored)
// holds the photos and a list.json of their file names; fill it with any 200 photos.
import { chromium } from 'playwright-core';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [base, label, gpu] = process.argv.slice(2);
const ctx = await chromium.launchPersistentContext(join(tmpdir(), 'lumen-bench-profile'), {
  channel: 'msedge', headless: true, viewport: { width: 1280, height: 860 },
  args: gpu ? ['--enable-unsafe-webgpu'] : ['--disable-gpu'],
});
const page = ctx.pages()[0] ?? (await ctx.newPage());
page.on('pageerror', (e) => console.log('pageerror', e.message));
const reset = async () => {
  await page.goto(base);
  await page.evaluate(() => new Promise((r) => { const q = indexedDB.deleteDatabase('lumen'); q.onsuccess = q.onerror = q.onblocked = r; }));
  await page.goto(base);
  await page.waitForFunction(() => document.body.dataset.state === 'empty', null, { timeout: 60_000 });
};
const run = (n) => page.evaluate(async (n) => {
  const names = (await (await fetch('/test-photos/bench/list.json')).json()).slice(0, n);
  const files = await Promise.all(names.map(async (x, i) => new File([await (await fetch(`/test-photos/bench/${x}`)).blob()], x, { lastModified: 1.7e12 + i * 1e6 })));
  const t0 = performance.now();
  window.__lumenIndex(files);
  await new Promise((r) => { const t = setInterval(() => { if (+document.getElementById('nav-stat').textContent.replace(/\D/g, '') >= n && document.body.dataset.state === 'ready' && document.getElementById('bg-idx').hidden !== false) { clearInterval(t); r(); } }, 100); });
  return { ms: performance.now() - t0, threads: navigator.hardwareConcurrency, gpu: !!navigator.gpu && !!(await navigator.gpu.requestAdapter?.().catch(() => null)) };
}, n);

await reset();
await run(8);          // warm-up: model downloads and compilation
await reset();
const r = await run(200);
console.log(`${label}: 200 photos in ${(r.ms / 1000).toFixed(1)} s = ${(r.ms / 200).toFixed(0)} ms/photo (cores ${r.threads}, WebGPU ${r.gpu})`);
await ctx.close();
