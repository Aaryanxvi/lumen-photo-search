/// <reference lib="webworker" />
// Indexing worker: decodes each photo, makes a thumbnail, reads EXIF and computes the SigLIP embedding.
// Everything runs here, on the device. The only network traffic is the one-time model downloads.
import {
  AutoModel,
  AutoProcessor,
  AutoTokenizer,
  CLIPVisionModelWithProjection,
  RawImage,
  SiglipTextModel,
  SiglipVisionModel,
  env,
} from '@huggingface/transformers';
import exifr from 'exifr';
// the runtime Transformers.js itself runs on (the same module, so one copy and one configuration): used directly for the
// two face models, which are plain ONNX files with no Transformers.js wrapper
import * as ort from 'onnxruntime-web/webgpu';
import { putPhoto } from './db';
import { CROP, DET, FACE_REPO, MIN_SIDE, cropFor, decodeYunet, detInput, upright } from './faces';
import { CLIP_ID as CLIP, MODEL_ID as MODEL } from './indexfile';
import { withSidecar } from './takeout';
import type { Face, IndexItem, Photo, WorkerIn, WorkerOut } from './types';

// The search model (MODEL_ID, SigLIP) is named in indexfile.ts, since saved indexes record which model made them.
// Other languages: a multilingual text encoder trained to land in CLIP ViT-B/32's image space, so photos also get
// a CLIP embedding (made from their thumbnails) the first time someone searches in another language.
const MULTI = 'sentence-transformers/clip-ViT-B-32-multilingual-v1';
// Sharper search (optional, graphics cards only): SigLIP2-Large, Apache-2.0. Its image model runs on WebGPU with 4-bit
// weights and full-precision maths (`q4`, ~197 MB), its text model on the CPU in 8-bit (~568 MB, most of it a
// 256k-word vocabulary). Photos get its embedding from their thumbnails. Not `q4f16` (the same weights with 16-bit
// maths, 1.7× faster: 348 ms a photo against 601): WebGPU computes that file wrongly. Measured on Intel Xe graphics over the same 41 thumbnails,
// its embeddings are 0.78 cosine from the true ones (fp16 on the CPU), where `q4` is 0.96 and either file on the
// CPU 0.97; searches then missed photos the search model finds.
const SHARP = 'onnx-community/siglip2-large-patch16-256-ONNX';
const THUMB = 512;
env.allowLocalModels = false;
// ONNX Runtime uses at most 4 CPU threads unless told otherwise. Indexing has the machine to itself (text reading waits
// for it to finish), so the CPU path may use all but one core.
(env.backends.onnx as { wasm?: { numThreads?: number } }).wasm!.numThreads = Math.max(1, Math.min(16, (navigator.hardwareConcurrency || 4) - 1));
// ONNX Runtime's loader and engine from Lumen's own files (public/vendor, copied by scripts/vendor.mjs), never from a CDN:
// code fetched from a third party would run in here, beside the photos
const VENDOR = new URL(import.meta.env.DEV ? '/vendor/' : '../vendor/', self.location.href).href;
(env.backends.onnx as { wasm?: { wasmPaths?: unknown } }).wasm!.wasmPaths = {
  mjs: `${VENDOR}ort-wasm-simd-threaded.asyncify.mjs`,
  wasm: `${VENDOR}ort-wasm-simd-threaded.asyncify.wasm`,
};
// and not copied into Transformers.js's own cache: a host that answers a missing file with its index page (a half-done
// deploy) would have that HTML kept for good, and indexing would never work again in that browser. The browser and the
// service worker cache these files anyway; the desktop app's app:// scheme cannot go into that cache at all.
env.useWasmCache = false;

const post = (m: WorkerOut) => postMessage(m);

// Model download progress, summed over each model's files.
const progressFor = (which: 'vision' | 'text' | 'multi' | 'clip' | 'sharp' | 'faces') => {
  const dl = new Map<string, [number, number]>();
  return (p: { status: string; file?: string; loaded?: number; total?: number }) => {
    if (p.status !== 'progress' || !p.file || !p.total) return;
    dl.set(p.file, [p.loaded ?? 0, p.total]);
    let loaded = 0, total = 0;
    for (const [a, b] of dl.values()) { loaded += a; total += b; }
    post({ type: 'model', loaded, total, which });
  };
};
// CPU path: wasm + 8-bit weights (~100 MB vision, ~110 MB text) runs everywhere.
// GPU path: the vision model runs on WebGPU in fp16 (~186 MB) when the graphics card supports it — much faster indexing.
const cpu = (which: 'vision' | 'text' | 'clip' | 'sharp') => ({ device: 'wasm', dtype: 'q8', progress_callback: progressFor(which) }) as const;

const gpuFp16 = async () => {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
    return !!(await gpu?.requestAdapter())?.features.has('shader-f16');
  } catch { return false; }
};

let vision: Promise<[any, any]> | undefined;
let text: Promise<[any, any]> | undefined;
let clip: Promise<[any, any]> | undefined;
let multi: Promise<[any, any, Float32Array]> | undefined;
let sharpVision: Promise<[any, any]> | undefined;
let sharpText: Promise<[any, any]> | undefined;
const getVision = () =>
  (vision ??= (async () => {
    const processor = await AutoProcessor.from_pretrained(MODEL);
    if (await gpuFp16()) {
      try {
        const m = await SiglipVisionModel.from_pretrained(MODEL, { device: 'webgpu', dtype: 'fp16', progress_callback: progressFor('vision') });
        post({ type: 'device', gpu: true });
        return [processor, m] as [any, any];
      } catch { /* fall back to the CPU */ }
    }
    post({ type: 'device', gpu: false });
    return [processor, await SiglipVisionModel.from_pretrained(MODEL, cpu('vision'))] as [any, any];
  })().catch((e) => { vision = undefined; throw e; }));
const getText = () =>
  (text ??= Promise.all([AutoTokenizer.from_pretrained(MODEL), SiglipTextModel.from_pretrained(MODEL, cpu('text'))])
    .catch((e) => { text = undefined; throw e; }));
const getClip = () =>
  (clip ??= Promise.all([AutoProcessor.from_pretrained(CLIP), CLIPVisionModelWithProjection.from_pretrained(CLIP, cpu('clip'))])
    .catch((e) => { clip = undefined; throw e; }));
const getSharpVision = () =>
  (sharpVision ??= Promise.all([
    AutoProcessor.from_pretrained(SHARP),
    SiglipVisionModel.from_pretrained(SHARP, { device: 'webgpu', dtype: 'q4', progress_callback: progressFor('sharp') }),
  ]).catch((e) => { sharpVision = undefined; throw e; }));
const getSharpText = () =>
  (sharpText ??= Promise.all([AutoTokenizer.from_pretrained(SHARP), SiglipTextModel.from_pretrained(SHARP, cpu('sharp'))])
    .catch((e) => { sharpText = undefined; throw e; }));

/** The multilingual model's last layer (768 → 512, no bias) ships as safetensors, so it is applied here by hand. */
async function denseWeights() {
  const url = `https://huggingface.co/${MULTI}/resolve/main/2_Dense/model.safetensors`;
  const cache = await caches.open('lumen-models');
  let res = await cache.match(url);
  if (!res) { res = await fetch(url); if (!res.ok) throw new Error(`model download failed (${res.status})`); await cache.put(url, res.clone()); }
  const buf = await res.arrayBuffer();
  const n = Number(new DataView(buf).getBigUint64(0, true));
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, n)));
  const [a, b] = head['linear.weight'].data_offsets as [number, number];
  return new Float32Array(buf.slice(8 + n + a, 8 + n + b)); // row-major [512][768]
}
const getMulti = () =>
  (multi ??= Promise.all([
    AutoTokenizer.from_pretrained(MULTI),
    // the repo's 8-bit ONNX file has a CPU-specific name, so it is picked by file name
    AutoModel.from_pretrained(MULTI, { device: 'wasm', dtype: 'fp32', model_file_name: 'model_quint8_avx2', progress_callback: progressFor('multi') }),
    denseWeights(),
  ]).catch((e) => { multi = undefined; throw e; }));


// ONNX sessions must not run at the same time, so every model call goes through one queue.
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const p = queue.then(fn);
  queue = p.catch(() => {});
  return p;
};

const unit = (v: Float32Array) => {
  let s = 0;
  for (const x of v) s += x * x;
  s = Math.sqrt(s) || 1;
  return v.map((x) => x / s);
};
const mean = (vs: Float32Array[]) => {
  const out = new Float32Array(vs[0].length);
  for (const v of vs) for (let i = 0; i < v.length; i++) out[i] += v[i];
  return unit(out);
};

async function thumbnail(src: Blob) {
  const bmp = await createImageBitmap(src);
  const s = Math.min(1, THUMB / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s));
  const c = new OffscreenCanvas(w, h);
  const x = c.getContext('2d')!;
  x.imageSmoothingQuality = 'high';
  x.drawImage(bmp, 0, 0, w, h);
  // the model gets these pixels directly, rather than decoding the WebP again
  const px = x.getImageData(0, 0, w, h), img = new RawImage(px.data, w, h, 4).rgb();
  const out = { w: bmp.width, h: bmp.height, img, blob: await c.convertToBlob({ type: 'image/webp', quality: 0.8 }) };
  bmp.close();
  return out;
}

async function exif(file: File) {
  try {
    const x = await exifr.parse(file);
    if (!x) return {};
    const date = x.DateTimeOriginal ?? x.CreateDate;
    const make = String(x.Make ?? '').trim(), model = String(x.Model ?? '').trim();
    return {
      taken: date instanceof Date && !isNaN(+date) ? +date : undefined,
      lat: typeof x.latitude === 'number' ? x.latitude : undefined,
      lon: typeof x.longitude === 'number' ? x.longitude : undefined,
      camera: (model.startsWith(make) ? model : `${make} ${model}`).trim() || undefined,
    };
  } catch {
    return {};
  }
}

/* pause and resume: the loop waits here between batches */
let paused = false;
let resume: (() => void) | undefined;
const whilePaused = () => (paused ? new Promise<void>((r) => (resume = r)) : Promise.resolve());

const BATCH = 8; // images per model call; batches keep the GPU (and CPU threads) busy

async function embedImages(model: any, processor: any, blobs: (Blob | RawImage)[]) {
  return serial(async () => {
    const imgs = await Promise.all(blobs.map((b) => (b instanceof Blob ? RawImage.fromBlob(b) : b)));
    const out = await model(await processor(imgs));
    const d = (out.pooler_output ?? out.image_embeds).data as Float32Array, n = d.length / blobs.length; // SigLIP ?? CLIP
    return blobs.map((_, k) => unit(d.slice(k * n, (k + 1) * n)));
  });
}

async function save(photo: Photo) {
  try { await putPhoto(photo); }
  catch (e) {
    if ((e as Error).name === 'QuotaExceededError') throw new Error('storage-full');
    throw e;
  }
  post({ type: 'photo', photo });
}

async function index(items: IndexItem[]) {
  const [processor, model] = await getVision();
  const stills = items.filter((x) => !x.frames), videos = items.filter((x) => x.frames);
  // one photo is decoded at a time (a full-size bitmap can take ~50 MB), but the next batch is decoded while the model
  // works on this one, so the two overlap instead of taking turns
  const prepare = async (batch: IndexItem[]) => {
    const ready: { item: IndexItem; t: Awaited<ReturnType<typeof thumbnail>>; m: Awaited<ReturnType<typeof exif>> }[] = [];
    for (const item of batch) {
      try { ready.push({ item, t: await thumbnail(item.decoded ?? item.file), m: await exif(item.file) }); }
      catch { post({ type: 'skip', path: item.path }); } // unreadable or unsupported
    }
    return ready;
  };
  let next = prepare(stills.slice(0, BATCH));
  for (let i = 0; i < stills.length; i += BATCH) {
    await whilePaused();
    const ready = await next;
    next = prepare(stills.slice(i + BATCH, i + 2 * BATCH));
    if (!ready.length) continue;
    let embs: Float32Array[];
    try { embs = await embedImages(model, processor, ready.map((r) => r.t.img)); }
    catch { ready.forEach((r) => post({ type: 'skip', path: r.item.path })); continue; }
    for (const [k, { item: { path, file, side }, t, m }] of ready.entries())
      await save(withSidecar({
        path, name: file.name, size: file.size, mtime: file.lastModified,
        w: t.w, h: t.h, taken: m.taken ?? file.lastModified,
        lat: m.lat, lon: m.lon, camera: m.camera, thumb: t.blob, emb: embs[k],
      }, side));
  }
  for (const { path, file, frames, side } of videos) {
    await whilePaused();
    try {
      const f = frames!;
      const frameEmbs: Float32Array[] = [];
      for (let i = 0; i < f.blobs.length; i += BATCH) frameEmbs.push(...(await embedImages(model, processor, f.blobs.slice(i, i + BATCH))));
      const t = await thumbnail(f.blobs[Math.floor(f.blobs.length / 2)]);
      const m = await exif(file);
      await save(withSidecar({
        path, name: file.name, size: file.size, mtime: file.lastModified, w: f.w, h: f.h,
        taken: m.taken ?? file.lastModified, lat: m.lat, lon: m.lon, camera: m.camera,
        thumb: t.blob, emb: mean(frameEmbs), video: { duration: f.duration, times: f.times, frames: frameEmbs },
      }, side));
    } catch (e) {
      if ((e as Error).message === 'storage-full') throw e;
      post({ type: 'skip', path });
    }
  }
  reportNet();
  post({ type: 'done' });
}

async function embedText(id: number, texts: string[], which?: 'multi' | 'sharp') {
  if (which === 'multi') {
    const [tokenizer, model, W] = await getMulti();
    const embs = await serial(async () => {
      const inputs = tokenizer(texts, { padding: true, truncation: true });
      const { last_hidden_state } = await model(inputs);
      const [b, t, d] = last_hidden_state.dims as number[], h = last_hidden_state.data as Float32Array;
      const mask = inputs.attention_mask.data as BigInt64Array | number[];
      return Array.from({ length: b }, (_, i) => {
        // mean over real tokens, then the 768 → 512 projection
        const pooled = new Float32Array(d);
        let n = 0;
        for (let j = 0; j < t; j++) if (Number(mask[i * t + j])) { n++; for (let k = 0; k < d; k++) pooled[k] += h[(i * t + j) * d + k]; }
        for (let k = 0; k < d; k++) pooled[k] /= n || 1;
        const out = new Float32Array(512);
        for (let r = 0; r < 512; r++) { let s = 0; for (let k = 0; k < d; k++) s += W[r * d + k] * pooled[k]; out[r] = s; }
        return unit(out);
      });
    });
    reportNet();
    return post({ type: 'embs', id, embs });
  }
  const [tokenizer, model] = await (which === 'sharp' ? getSharpText() : getText());
  const embs = await serial(async () => {
    // SigLIP (and SigLIP2) was trained on lowercase text padded to 64 tokens, and only works well given the same
    const { pooler_output } = await model(tokenizer(texts.map((t) => t.toLowerCase()), { padding: 'max_length', max_length: 64, truncation: true }));
    const d = pooler_output.data as Float32Array, n = d.length / texts.length;
    return texts.map((_, i) => unit(d.slice(i * n, (i + 1) * n)));
  });
  reportNet();
  post({ type: 'embs', id, embs });
}

/**
 * Embeds stored thumbnails: with SigLIP (a library indexed by an older model), CLIP (search in other languages) or
 * SigLIP2-Large (sharper search).
 */
async function embedThumbs(id: number, images: Blob[], which?: 'clip' | 'sharp') {
  const [processor, model] = await (which === 'clip' ? getClip() : which === 'sharp' ? getSharpVision() : getVision());
  const embs: Float32Array[] = [];
  for (let i = 0; i < images.length; i += BATCH) embs.push(...(await embedImages(model, processor, images.slice(i, i + BATCH))));
  reportNet();
  post({ type: 'embs', id, embs });
}


/* ---------------- faces (face grouping, when the user turned it on) ---------------- */
/** A model file from Hugging Face, kept in the browser's cache after the first download. */
async function modelFile(path: string, report: (p: { status: string; file: string; loaded: number; total: number }) => void) {
  const url = `https://huggingface.co/${path}`, cache = await caches.open('lumen-models');
  const hit = await cache.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`model download failed (${res.status})`);
  const total = +(res.headers.get('content-length') ?? 0), parts: Uint8Array[] = [];
  let loaded = 0;
  for (const reader = res.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    if (total) report({ status: 'progress', file: path, loaded, total });
  }
  const bytes = new Uint8Array(loaded);
  let at = 0;
  for (const p of parts) { bytes.set(p, at); at += p.length; }
  await cache.put(url, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })).catch(() => {}); // storage full: download again next time
  return bytes;
}
let faceModels: Promise<[ort.InferenceSession, ort.InferenceSession]> | undefined;
const getFaces = () =>
  (faceModels ??= (async () => {
    const report = progressFor('faces');
    const [det, rec] = await Promise.all([modelFile(FACE_REPO.det, report), modelFile(FACE_REPO.rec, report)]);
    // on the processor: both models are small (a few milliseconds each), and the graphics card stays free for indexing
    const quiet = { executionProviders: ['wasm'], logSeverityLevel: 3 as const }; // errors only: SFace's file makes the runtime warn about every weight
    return [await ort.InferenceSession.create(det, quiet), await ort.InferenceSession.create(rec, quiet)] as [ort.InferenceSession, ort.InferenceSession];
  })().catch((e) => { faceModels = undefined; throw e; }));

/** The faces in one image: where each is, and the numbers that describe it (faces.ts explains the steps). */
async function facesIn(src: Blob): Promise<Face[]> {
  const [det, rec] = await getFaces();
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(src); } catch { return []; } // unreadable: no faces
  try {
    const W = bmp.width, H = bmp.height, s = DET / Math.max(W, H);
    const c = new OffscreenCanvas(DET, DET), x = c.getContext('2d', { willReadFrequently: true })!;
    x.fillStyle = '#000';
    x.fillRect(0, 0, DET, DET);
    x.imageSmoothingQuality = 'high';
    x.drawImage(bmp, 0, 0, Math.max(1, Math.round(W * s)), Math.max(1, Math.round(H * s)));
    const input = new ort.Tensor('float32', detInput(x.getImageData(0, 0, DET, DET).data), [1, 3, DET, DET]);
    const out = await serial(() => det.run({ input }));
    const faces: Face[] = [];
    // ponytail: at most 30 faces a photo, the surest first; a stadium crowd is not people the user will name
    for (const d of decodeYunet(out as Record<string, { data: ArrayLike<number> }>).filter((d) => Math.max(d.w, d.h) / s >= MIN_SIDE).slice(0, 30)) {
      const k = cropFor(d, s, W, H), cc = new OffscreenCanvas(k.ow, k.oh), cx = cc.getContext('2d', { willReadFrequently: true })!;
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(bmp, k.x, k.y, k.w, k.h, 0, 0, k.ow, k.oh);
      const data = new ort.Tensor('float32', upright(cx.getImageData(0, 0, k.ow, k.oh).data, k.ow, k.oh, k.pts), [1, 3, CROP, CROP]);
      const { fc1 } = await serial(() => rec.run({ data }));
      faces.push({ box: k.box, score: d.score, emb: unit(Float32Array.from(fc1.data as Float32Array)) });
    }
    return faces;
  } finally { bmp.close(); }
}
async function findFaces(id: number, images: Blob[]) {
  const faces: Face[][] = [];
  for (const b of images) faces.push(await facesIn(b));
  reportNet();
  post({ type: 'faces', id, faces });
}

/** Tells the page what this worker downloaded (the privacy panel lists every connection). */
const reported = new Set<string>();
function reportNet() {
  const entries = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
    .filter((e) => !reported.has(e.name))
    .map((e) => { reported.add(e.name); return { url: e.name, size: e.transferSize || e.encodedBodySize || 0 }; });
  if (entries.length) post({ type: 'net', entries });
}

let jobs: Promise<unknown> = Promise.resolve();
onmessage = (e: MessageEvent<WorkerIn>) => {
  const m = e.data;
  const fail = (id?: number) => (err: unknown) => {
    reportNet();
    post({ type: 'error', id, message: err instanceof Error ? err.message : String(err) });
  };
  if (m.type === 'pause') { paused = m.on; if (!paused) { resume?.(); resume = undefined; } }
  else if (m.type === 'index') jobs = jobs.then(() => index(m.items)).catch(fail());
  else if (m.type === 'images') embedThumbs(m.id, m.images, m.model).catch(fail(m.id));
  else if (m.type === 'faces') findFaces(m.id, m.images).catch(fail(m.id));
  else embedText(m.id, m.texts, m.model).catch(fail(m.id));
};
