// Lumen, private photo search in the browser. Copyright 2026 Aaryanxvi. Licensed under the Apache License 2.0:
// source and licence at https://github.com/Aaryanxvi/lumen-photo-search
//
// Lumen service worker: keeps the app usable offline, and adds the cross-origin isolation headers that let
// the in-browser model use several CPU threads on hosts that cannot set headers (such as GitHub Pages).
// Network first, so updates arrive as soon as the app is online; the cache answers when it is not.
// The search model is cached separately by Transformers.js, and the text reader's data by Tesseract.
// It also tells the page about every request (address and method), for the in-app privacy panel.
const CACHE = 'lumen-v2';
const CSP = '__LUMEN_CSP__';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const isolate = (res) => {
  if (!res || res.type === 'opaque' || res.status === 0) return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'credentialless');
  // the build writes electron/csp.mjs's policy here; a worker obeys only a header, so this is what covers the indexing worker
  if (!CSP.startsWith('__')) h.set('Content-Security-Policy', CSP);
  h.set('X-Content-Type-Options', 'nosniff');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
};

const tell = (req) =>
  self.clients.matchAll({ type: 'window' }).then((cs) => cs.forEach((c) => c.postMessage({ type: 'net', url: req.url, method: req.method })));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  e.waitUntil(tell(req));
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return isolate(res);
    } catch {
      const hit = (await cache.match(req)) ?? (req.mode === 'navigate' ? await cache.match('./') : undefined);
      if (hit) return isolate(hit);
      throw new Error('offline');
    }
  })());
});
