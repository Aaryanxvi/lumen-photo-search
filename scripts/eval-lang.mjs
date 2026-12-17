// Search in other languages: ranking (average precision) of the 52 visual screenshot queries, in English and translated
// (eval/lang/translations.json), for the app's current other-language path (multilingual text model → CLIP B/32 image
// embeddings) and for SigLIP models used directly.  node scripts/eval-lang.mjs <model id>...   ('multi' = current path)
import fs from 'node:fs';
import path from 'node:path';
import { AutoModel, AutoTokenizer, SiglipTextModel } from '@huggingface/transformers';

const cache = 'eval/screenshots';
const T = JSON.parse(fs.readFileSync('eval/lang/translations.json', 'utf8'));
const labels = Object.assign({}, ...['eval/screenshots.json', 'eval/heldout.json'].map((f) => JSON.parse(fs.readFileSync(f, 'utf8'))));
const qs = Object.keys(T).map((q) => ({ q, want: new Set(labels[q].files ?? labels[q]), ignore: new Set(labels[q].ignore ?? []) }));
const LANGS = ['en', 'es', 'fr', 'hi', 'ja', 'zh'];
const unit = (v) => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1; return Float32Array.from(v, (x) => x / s); };
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const REPO = {
  'siglip-256': 'Xenova/siglip-base-patch16-256', 'siglip-l-256': 'Xenova/siglip-large-patch16-256',
  'siglip2-l-256': 'onnx-community/siglip2-large-patch16-256-ONNX', 'siglip2-256-fp16': 'onnx-community/siglip2-base-patch16-256-ONNX',
  'siglip2-b32-256-fp16': 'onnx-community/siglip2-base-patch32-256-ONNX',
};

async function multiEncoder() {
  const MULTI = 'sentence-transformers/clip-ViT-B-32-multilingual-v1';
  const tok = await AutoTokenizer.from_pretrained(MULTI);
  const model = await AutoModel.from_pretrained(MULTI, { dtype: 'fp32', model_file_name: 'model_quint8_avx2' });
  const wf = path.join('eval/work', 'multi-dense.safetensors');
  if (!fs.existsSync(wf)) fs.writeFileSync(wf, Buffer.from(await (await fetch(`https://huggingface.co/${MULTI}/resolve/main/2_Dense/model.safetensors`)).arrayBuffer()));
  const buf = fs.readFileSync(wf), n = Number(buf.readBigUInt64LE(0)), head = JSON.parse(buf.subarray(8, 8 + n).toString());
  const [a, b] = head['linear.weight'].data_offsets, W = new Float32Array(buf.buffer.slice(buf.byteOffset + 8 + n + a, buf.byteOffset + 8 + n + b));
  return async (t) => {
    const inputs = tok([t], { padding: true, truncation: true });
    const { last_hidden_state: h } = await model(inputs), [, L, d] = h.dims, mask = inputs.attention_mask.data;
    const pooled = new Float32Array(d); let c = 0;
    for (let j = 0; j < L; j++) if (Number(mask[j])) { c++; for (let k = 0; k < d; k++) pooled[k] += h.data[j * d + k]; }
    const out = new Float32Array(512);
    for (let r = 0; r < 512; r++) { let s = 0; for (let k = 0; k < d; k++) s += W[r * d + k] * pooled[k] / c; out[r] = s; }
    return unit(out);
  };
}
async function siglipEncoder(repo) {
  const tok = await AutoTokenizer.from_pretrained(repo), m = await SiglipTextModel.from_pretrained(repo, { dtype: 'q8' });
  return async (t) => unit((await m(tok([t.toLowerCase()], { padding: 'max_length', max_length: 64, truncation: true }))).pooler_output.data);
}

for (const id of process.argv.slice(2)) {
  const j = JSON.parse(fs.readFileSync(path.join(cache, `${id === 'multi' ? 'clip-b32' : id}.json`), 'utf8'));
  const embs = j.embs.map((e) => Float32Array.from(e));
  const enc = id === 'multi' ? await multiEncoder() : await siglipEncoder(REPO[id]);
  const line = [id.padEnd(22)];
  for (const lang of LANGS) {
    let sum = 0;
    for (const { q, want, ignore } of qs) {
      const e = await enc(lang === 'en' ? q : T[q][lang]);
      const order = j.files.map((f, i) => ({ f, s: dot(embs[i], e) })).filter((x) => !ignore.has(x.f)).sort((a, b) => b.s - a.s);
      let hit = 0, ap = 0; order.forEach((x, k) => { if (want.has(x.f)) ap += ++hit / (k + 1); }); sum += ap / want.size;
    }
    line.push(`${lang} ${(100 * sum / qs.length).toFixed(1)}%`);
  }
  console.log(line.join('  '));
}
