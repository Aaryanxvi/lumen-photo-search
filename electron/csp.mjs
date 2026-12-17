// Lumen's Content Security Policy, in one place. The browser itself blocks every connection except Lumen's own files
// and the model host (Hugging Face): it backs the in-app "0 photos sent" promise. It is sent as a response header on
// every file (the desktop app's app:// handler, the website's service worker, vite preview) because a worker obeys only
// a header, never the page's <meta> tag; the meta tag stays for the website's first visit, before the service worker.
// Not used in dev, where Vite needs inline scripts and a websocket.
export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' blob:",
  "worker-src 'self' blob:",
  "connect-src 'self' https://huggingface.co https://*.huggingface.co https://*.hf.co blob: data:",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');
