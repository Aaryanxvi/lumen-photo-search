// Copies the runtime files ONNX Runtime and Tesseract would otherwise fetch from cdn.jsdelivr.net into public/vendor/,
// so Lumen serves them itself: no code from a third party runs inside the app. Run by predev and prebuild.
// The versions are the installed ones (package-lock.json), so they always match the libraries that load them.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'vendor');
const nm = (p) => join(root, 'node_modules', p);
const files = [
  // the loader and engine Transformers.js points ONNX Runtime at (src/worker.ts sets wasmPaths to these)
  'onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs',
  'onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm',
  // Tesseract's worker, its engine (the LSTM-only builds it picks by CPU features) and the English data (src/ocr.ts)
  'tesseract.js/dist/worker.min.js',
  'tesseract.js-core/tesseract-core-lstm.wasm.js',
  'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js',
  '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
];
mkdirSync(out, { recursive: true });
for (const f of files) copyFileSync(nm(f), join(out, f.split('/').pop()));
console.log(`vendor: ${files.length} files in public/vendor`);
