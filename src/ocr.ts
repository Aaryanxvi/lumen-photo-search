// Reads text inside photos (screenshots, receipts, documents) with Tesseract, on the device.
// Tesseract's engine and English language data ship with Lumen.
import { createWorker } from 'tesseract.js';

let worker: ReturnType<typeof createWorker> | undefined;
// Tesseract's worker, engine and English data from Lumen's own files (public/vendor, copied by scripts/vendor.mjs),
// never from its default CDN: code fetched from a third party would run inside the app
const vendor = () => new URL('vendor/', document.baseURI).href;

/** Bumped when the way text is read changes, so photos read the old way are read again in the background. */
export const OCR_VERSION = 2;

/**
 * The words Tesseract is reasonably sure of (confidence ≥ 30). Textures such as waves or foliage read as
 * low-confidence noise; keeping words one by one (not dropping a photo's whole text when much of it is noise)
 * keeps the text of slides full of formulas and of photos taken of a screen.
 */
export const confident = (words: { text: string; confidence: number }[], min = 30) =>
  words.filter((w) => w.confidence >= min).map((w) => w.text).join(' ').slice(0, 4000);

export async function readText(img: Blob) {
  // Tesseract prints harmless notes ("Image too small to scale!!") for tiny lines of text: keep them out of the console
  const w = await (worker ??= createWorker('eng', 1, { workerPath: `${vendor()}worker.min.js`, corePath: vendor(), langPath: vendor(), workerBlobURL: false }).then(async (w) => { await w.setParameters({ debug_file: '/dev/null' }); return w; }));
  const { data } = await w.recognize(img, {}, { blocks: true });
  return confident((data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words))));
}
