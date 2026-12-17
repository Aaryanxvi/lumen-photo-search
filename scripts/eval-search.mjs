// Search quality benchmark. Runs the app's models in Node over a folder of photos, then scores the app's own
// ranking (src/search.ts) against hand-judged queries. This is how SigLIP-256 and the thresholds were chosen.
//
//   node scripts/eval-search.mjs embed <photos> <cache> [model...]   image embeddings of 512px thumbnails, like the app
//   node scripts/eval-search.mjs ocr   <photos> <cache>              Tesseract words (with confidence) of every photo
//   node scripts/eval-search.mjs score <photos> <cache> <labels.json> [model]
//   node scripts/eval-search.mjs centroid [model]                    src/data/centroid.ts (centroid-sharp.ts for
//                                                                    siglip2-l-256) from scripts/captions.txt
//
// labels.json: { "<query>": ["<file name>", ...] } or { "<query>": { "kind": "visual" | "text", "files": [...],
// "ignore": [...] } }, listing every photo in the folder that should come back for the query (`ignore`: photos that
// count neither way, e.g. a barely visible object). Results (average precision, precision of shown results, recall):
//   1,145 real screenshots, 47 queries: CLIP B/32 52%, 26%, 68%; SigLIP-256 + calibrated cutoff 79%, 73%, 70%;
//   2026-12-08 (results() v2: text read by word confidence, generic-caption correction, z-scores) 86%, 80%, 74%.
//   The same screenshots, 27 held-out queries never used for tuning: 66%, 65%, 59% → 73%, 67%, 77%.
//   Controls, never tuned on: 606 older screenshots (14 queries) 77%, 81%, 54% → 78%, 80%, 70%; a real camera roll
//   (59 photos, 16 queries) 90%, 87%, 64% → 93%, 92%, 86%; 2,500 COCO val2017 photos (80 object queries, labels by
//   COCO's annotators) 74%, 91%, 44% → 74%, 85%, 56%. 40 stock sample photos: 99%, 94%, 92% → 99%, 91%, 94%.
//   Later on 2026-12-08, `score` began embedding each query on its own, as the app does (the 8-bit text model gives a
//   query a slightly different embedding when it shares a batch, which flips results at the edge of the cutoff). With
//   that and phrases that may have gaps (GAP in src/search.ts): tuned 86%, 79%, 74%; held-out 73%, 67%, 77%; older
//   screenshots 79%, 81%, 71%; camera roll 93%, 93%, 86%; COCO 74%, 85%, 56%; stock sample 99%, 91%, 94%.
//   2026-12-09: results() shows nothing when no photo passes (it showed the closest one). No score moved: that photo
//   was never shown when a query had something to find. `score` now ends with how often nothing is shown, and what
//   is shown once each query's wanted photos are taken out of the library.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import sharp from 'sharp';
import {
  AutoProcessor, AutoTokenizer, CLIPTextModelWithProjection, CLIPVisionModelWithProjection, RawImage, SiglipTextModel, SiglipVisionModel,
} from '@huggingface/transformers';

// Models compared. Only the SigLIP-256 scores are calibrated for src/search.ts, so `score` is meant for it.
const MODELS = {
  'clip-b32': { repo: 'Xenova/clip-vit-base-patch32', kind: 'clip', dtype: 'q8' },          // before
  'clip-b16': { repo: 'Xenova/clip-vit-base-patch16', kind: 'clip', dtype: 'q8' },          // worse than B/32 on screenshots
  'mobileclip-blt': { repo: 'Xenova/mobileclip_blt', kind: 'clip', dtype: 'fp32', tdtype: 'q8', tpad: 77 },
  'siglip-224': { repo: 'Xenova/siglip-base-patch16-224', kind: 'siglip', dtype: 'q8' },
  'siglip-256': { repo: 'Xenova/siglip-base-patch16-256', kind: 'siglip', dtype: 'q8' },    // chosen (CPU: 8-bit)
  'siglip-256-fp16': { repo: 'Xenova/siglip-base-patch16-256', kind: 'siglip', dtype: 'fp16', tdtype: 'q8' }, // as on a GPU
  'siglip-256-fp32': { repo: 'Xenova/siglip-base-patch16-256', kind: 'siglip', dtype: 'fp32', tdtype: 'q8' },
  'siglip-384': { repo: 'Xenova/siglip-base-patch16-384', kind: 'siglip', dtype: 'q8' },    // as good, 2.4× slower
  'siglip2-224': { repo: 'onnx-community/siglip2-base-patch16-224-ONNX', kind: 'siglip', dtype: 'q8' }, // worse, 283 MB text model
  // larger models; cal: logit_scale and logit_bias from Google's weights (google/<name>), for `score`
  'siglip-l-256': { repo: 'Xenova/siglip-large-patch16-256', kind: 'siglip', dtype: 'q8', cal: [4.700696, -12.654626] },
  'siglip2-l-256': { repo: 'onnx-community/siglip2-large-patch16-256-ONNX', kind: 'siglip', dtype: 'q8', cal: [4.682591, -16.347614] },
  'siglip2-l-256-q4': { repo: 'onnx-community/siglip2-large-patch16-256-ONNX', kind: 'siglip', dtype: 'q4', tdtype: 'q8', cal: [4.682591, -16.347614] }, // the app's "sharper search" (q4f16 on WebGPU)
  'siglip2-b32-256': { repo: 'onnx-community/siglip2-base-patch32-256-ONNX', kind: 'siglip', dtype: 'q8', cal: [4.717003, -16.766876] },
  'siglip2-256': { repo: 'onnx-community/siglip2-base-patch16-256-ONNX', kind: 'siglip', dtype: 'q8', cal: [4.726513, -16.771803] },
  // SigLIP2 base: the 8-bit image models are distorted (cosine to fp16 ~0.79), so these use 16-bit image weights
  'siglip2-b32-256-fp16': { repo: 'onnx-community/siglip2-base-patch32-256-ONNX', kind: 'siglip', dtype: 'fp16', tdtype: 'q8', cal: [4.717003, -16.766876] },
  'siglip2-256-fp16': { repo: 'onnx-community/siglip2-base-patch16-256-ONNX', kind: 'siglip', dtype: 'fp16', tdtype: 'q8', cal: [4.726513, -16.771803] },
  'siglip2-so400m-256': { repo: 'onnx-community/siglip2-so400m-patch16-256-ONNX', kind: 'siglip', dtype: 'q8' }, // 8-bit image model broken (scores ~0)
};

// <photos> is a folder, or a .json list of absolute paths (photos spread over several folders, e.g. a camera roll)
const [cmd, photos, cache, ...rest] = process.argv.slice(2);
const isList = photos?.endsWith('.json');
const files = () => (isList ? JSON.parse(fs.readFileSync(photos, 'utf8')) : fs.readdirSync(photos).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).sort());
const full = (f) => (isList ? f : path.join(photos, f));
const thumbPath = (f) => path.join(cache, 'thumbs', `${isList ? crypto.createHash('md5').update(f).digest('hex') : f}.webp`);
const unit = (v) => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1; return v.map((x) => x / s); };

async function thumbs() {
  fs.mkdirSync(path.join(cache, 'thumbs'), { recursive: true });
  for (const f of files()) // turned upright by their EXIF orientation, as the browser does
    if (!fs.existsSync(thumbPath(f)))
      await sharp(full(f)).rotate().resize(512, 512, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toFile(thumbPath(f));
}
const load = async (f) => {
  const { data, info } = await sharp(thumbPath(f)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return new RawImage(new Uint8ClampedArray(data), info.width, info.height, 3);
};

async function embed(id) {
  const m = MODELS[id], fs_ = files();
  const processor = await AutoProcessor.from_pretrained(m.repo);
  const model = await (m.kind === 'siglip' ? SiglipVisionModel : CLIPVisionModelWithProjection).from_pretrained(m.repo, { dtype: m.dtype });
  const embs = [], t0 = Date.now();
  for (let i = 0; i < fs_.length; i += 8) {
    const imgs = await Promise.all(fs_.slice(i, i + 8).map(load));
    const out = await model(await processor(imgs)), t = out.pooler_output ?? out.image_embeds, n = t.data.length / imgs.length;
    embs.push(...imgs.map((_, k) => unit(t.data.slice(k * n, (k + 1) * n))));
    if (i % 200 === 0) console.log(id, i, `${((Date.now() - t0) / (i + 8)).toFixed(0)} ms/photo`);
  }
  fs.writeFileSync(path.join(cache, `${id}.json`), JSON.stringify({ files: fs_, embs: embs.map((e) => Array.from(e, (x) => +x.toFixed(5))) }));
}

async function textEncoder(id) {
  const m = MODELS[id];
  const tokenizer = await AutoTokenizer.from_pretrained(m.repo);
  const model = await (m.kind === 'siglip' ? SiglipTextModel : CLIPTextModelWithProjection).from_pretrained(m.repo, { dtype: m.tdtype ?? m.dtype });
  const pad = m.kind === 'siglip' ? 64 : m.tpad; // these models only work on text padded to their training length
  return async (texts) => {
    const out = await model(tokenizer(m.kind === 'siglip' ? texts.map((t) => t.toLowerCase()) : texts, pad ? { padding: 'max_length', max_length: pad, truncation: true } : { padding: true, truncation: true }));
    const t = out.pooler_output ?? out.text_embeds, n = t.data.length / texts.length;
    return texts.map((_, k) => unit(t.data.slice(k * n, (k + 1) * n)));
  };
}

/** Every word Tesseract reads, with its confidence: { "<file>": [[word, confidence], ...] } in ocr-words.json. */
async function ocr() {
  const { createWorker } = await import('tesseract.js');
  const out = path.join(cache, 'ocr-words.json');
  const done = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
  const todo = files().filter((f) => !(f in done));
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(6, os.cpus().length >> 1)) }, async () => {
    const w = await createWorker('eng');
    await w.setParameters({ debug_file: '/dev/null' });
    while (next < todo.length) {
      const f = todo[next++];
      const { data } = await w.recognize(full(f), {}, { blocks: true });
      done[f] = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words))).map((x) => [x.text, Math.round(x.confidence)]);
      if (next % 50 === 0) { console.log('ocr', next, '/', todo.length); fs.writeFileSync(out, JSON.stringify(done)); }
    }
    await w.terminate();
  }));
  fs.writeFileSync(out, JSON.stringify(done));
}

/** The average text embedding of generic captions, which results() takes partly out of every query. */
// The app's models, and the file and name `centroid` writes each one's average caption under (src/data/<file>.ts).
const APP = { 'siglip-256': ['centroid', 'CENTROID'], 'siglip2-l-256': ['centroid-sharp', 'CENTROID_SHARP'] };
async function centroid(id = 'siglip-256') {
  const captions = fs.readFileSync(path.join(import.meta.dirname, 'captions.txt'), 'utf8').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const enc = await textEncoder(id);
  let c;
  for (let i = 0; i < captions.length; i += 32)
    for (const e of await enc(captions.slice(i, i + 32))) { c ??= new Float64Array(e.length); e.forEach((x, k) => (c[k] += x / captions.length)); }
  const [file, name] = APP[id], out = path.join(import.meta.dirname, `../src/data/${file}.ts`);
  const head = fs.readFileSync(path.join(import.meta.dirname, '../src/data/centroid.ts'), 'utf8').split(/\r?\n/).filter((l) => l.startsWith('//')).join('\n')
    .replace('The average SigLIP text embedding', `The average text embedding (${MODELS[id].repo})`).replace('eval-search.mjs centroid`', `eval-search.mjs centroid ${id}\``);
  fs.writeFileSync(out, `${head}\nexport const ${name} = Float32Array.from(${JSON.stringify(Array.from(c, (x) => +x.toFixed(5)))});\n`);
  console.log(captions.length, 'captions →', out);
}

/** Ranking alone, for comparing models: average precision of plain similarity, and after taking out `generic` × the
 * model's own average caption (CENTROID's recipe). No cutoff and no text read from photos. */
async function ap(labelsFile, ids) {
  const labels = Object.entries(JSON.parse(fs.readFileSync(labelsFile, 'utf8'))).map(([q, v]) => ({ q, want: new Set(v.files ?? v), ignore: new Set(v.ignore ?? []) }));
  const captions = fs.readFileSync(path.join(import.meta.dirname, 'captions.txt'), 'utf8').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  for (const id of ids) {
    const j = JSON.parse(fs.readFileSync(path.join(cache, `${id}.json`), 'utf8')), embs = j.embs.map((e) => Float32Array.from(e));
    const enc = await textEncoder(id), qs = [];
    for (const l of labels) qs.push((await enc([l.q]))[0]);
    const cfile = path.join(import.meta.dirname, '../eval/work', `centroid-${id}.json`);
    let c = fs.existsSync(cfile) ? Float32Array.from(JSON.parse(fs.readFileSync(cfile, 'utf8'))) : undefined;
    if (!c) {
      c = new Float32Array(qs[0].length);
      for (let i = 0; i < captions.length; i += 32) for (const e of await enc(captions.slice(i, i + 32))) e.forEach((x, k) => (c[k] += x / captions.length));
      fs.mkdirSync(path.dirname(cfile), { recursive: true }); fs.writeFileSync(cfile, JSON.stringify(Array.from(c)));
    }
    const d = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
    const gen = embs.map((e) => d(e, c));
    const line = [id.padEnd(20)];
    for (const g of [0, 0.5, 0.75, 1]) {
      let sum = 0;
      labels.forEach(({ want, ignore }, qi) => {
        const order = j.files.map((f, i) => ({ f, s: d(embs[i], qs[qi]) - g * gen[i] })).filter((x) => !ignore.has(x.f)).sort((a, b) => b.s - a.s);
        let hit = 0, a = 0; order.forEach((x, k) => { if (want.has(x.f)) a += ++hit / (k + 1); }); sum += a / want.size;
      });
      line.push(`generic ${g}: ${(100 * sum / labels.length).toFixed(1)}%`);
    }
    console.log(line.join('   '));
  }
}

/** Runs every labelled query through the app's search (src/search.ts) and reports how well it did. */
async function score(labelsFile, id = 'siglip-256') {
  const { results, closest, cosAt: cosAtBase, dot, BASE } = await import('../src/search.ts');
  // another model: its own scale and bias, and its average caption (made by `ap`)
  const cal = MODELS[id].cal, model = !cal ? BASE : { scale: Math.exp(cal[0]), bias: cal[1],
    centroid: Float32Array.from(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, `../eval/work/centroid-${id}.json`), 'utf8'))) };
  const cosAt = (p) => cosAtBase(p, model);
  const { confident } = await import('../src/ocr.ts');
  const labels = Object.entries(JSON.parse(fs.readFileSync(labelsFile, 'utf8'))).map(([q, v]) => ({ q, kind: v.kind ?? 'visual', want: new Set(v.files ?? v), ignore: new Set(v.ignore ?? []) }));
  const j = JSON.parse(fs.readFileSync(path.join(cache, `${id}.json`), 'utf8'));
  const read = (name) => (fs.existsSync(path.join(cache, name)) ? JSON.parse(fs.readFileSync(path.join(cache, name), 'utf8')) : undefined);
  const words = read(process.env.OCR ?? 'ocr-words.json'), plain = read('ocr.json') ?? {}; // ocr.json: whole text, from before word confidence
  const textOf = (f) => (words?.[f] ? confident(words[f].map(([text, confidence]) => ({ text, confidence }))) : plain[f] ?? '');
  const enc = await textEncoder(id);
  // like the app: text is read only from photos that might hold some (main.ts, readTextInPhotos)
  const texty = await enc(['a document, receipt or text on paper', 'a screenshot of a phone or computer screen', 'handwritten notes on a whiteboard', 'a sign or poster with text']);
  const items = j.files.map((f, i) => {
    const emb = Float32Array.from(j.embs[i]);
    return { f, emb, text: texty.some((t) => dot(emb, t) >= cosAt(1e-6)) ? textOf(f) : undefined };
  });
  // one query per call, as the app does: the 8-bit text model rounds its intermediate values over the whole batch, so a
  // query embedded next to others comes out a little different (cosine 0.993–0.999 to itself alone) and results at the
  // edge of the cutoff flip. The four "might hold text" descriptions above go in one call in the app too.
  const qs = []; for (const l of labels) qs.push((await enc([l.q]))[0]);
  const pct = (x) => `${(100 * x).toFixed(0).padStart(3)}%`;
  const rows = labels.map(({ q, kind, want, ignore }, i) => {
    const shown = results(items, qs[i], q, model).map((x) => x.f).filter((f) => !ignore.has(f)), seen = new Set(shown);
    const rest = closest(items, qs[i], model).map((x) => x.f).filter((f) => !seen.has(f) && !ignore.has(f));
    const ranked = [...shown, ...rest]; // what the app shows, then the rest in the order "Show more" adds it
    let hit = 0, ap = 0;
    ranked.forEach((f, k) => { if (want.has(f)) ap += ++hit / (k + 1); });
    const tp = shown.filter((f) => want.has(f)).length;
    const more = rest.slice(0, 60), tpMore = more.filter((f) => want.has(f)).length; // one click of "Show more" (PAGE in main.ts)
    // with the right photos taken out, the library has nothing to find: what the search shows then is all wrong
    const bare = items.filter((x) => !want.has(x.f) && !ignore.has(x.f)), wrong = results(bare, qs[i], q, model).length;
    const r = { q, kind, ap: ap / want.size, p: shown.length ? tp / shown.length : 0, r: tp / want.size, n: shown.length, want: want.size,
      mp: more.length ? tpMore / more.length : 0, mr: (tp + tpMore) / want.size, wrong };
    console.log(`${q.padEnd(30)} ranking ${pct(r.ap)}   shown ${String(r.n).padStart(4)} (want ${String(r.want).padStart(3)})  precision ${pct(r.p)}  recall ${pct(r.r)}  show more: precision ${pct(r.mp)}`);
    return r;
  });
  for (const kind of ['visual', 'text', undefined]) {
    const k = rows.filter((x) => !kind || x.kind === kind), mean = (key) => k.reduce((s, x) => s + x[key], 0) / (k.length || 1);
    if (k.length) console.log(`${(kind ?? 'all').padEnd(7)} ${k.length} queries: ranking (average precision) ${pct(mean('ap'))}, shown results precision ${pct(mean('p'))}, recall ${pct(mean('r'))}; after one "Show more": its 60 photos' precision ${pct(mean('mp'))}, recall ${pct(mean('mr'))}`);
  }
  // "No photos match": said wrongly (there was something to find), and said rightly (the wanted photos taken out)
  const quiet = rows.filter((x) => !x.wrong).length;
  console.log(`nothing shown for ${rows.filter((x) => !x.n).length} of ${rows.length} queries; with the wanted photos taken out, nothing shown for ${quiet} of ${rows.length} (the other ${rows.length - quiet} show ${(rows.reduce((s, x) => s + x.wrong, 0) / (rows.length - quiet || 1)).toFixed(1)} wrong photos on average)`);
}

if (cmd === 'embed') { await thumbs(); for (const id of rest.length ? rest : ['siglip-256']) await embed(id); }
else if (cmd === 'ocr') await ocr();
else if (cmd === 'score') await score(rest[0], rest[1]);
else if (cmd === 'centroid') await centroid(photos);
else if (cmd === 'ap') await ap(rest[0], rest.slice(1));
else console.log('usage: node scripts/eval-search.mjs embed|ocr|score <photos> <cache> ... | centroid (see the top of this file)');
