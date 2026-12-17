// How often "Free up space" would call a photo a screenshot by its look (the rule in src/main.ts `cleanable`: the
// Insights label that fits a photo best is "a screenshot", with at least a 0.1% chance by SigLIP).
// Run over the search benchmark's caches: every photo of the screenshot folders should be one, none of the others.
//   node scripts/eval-clean.mjs <cache folder>...      e.g. eval/screenshots eval/onedrive eval/camroll
// File names and "no camera took it" also count in the app; this measures the look alone, so it is the worst case.
import fs from 'node:fs';
import path from 'node:path';
import { AutoTokenizer, SiglipTextModel } from '@huggingface/transformers';
import { cosAt, dot } from '../src/search.ts';

// the same labels as LABELS in src/main.ts
const LABELS = ['a beach', 'mountains', 'food', 'a pet dog or cat', 'a city', 'a document', 'a screenshot', 'a sunset', 'snow', 'flowers', 'a car', 'a group of people', 'a forest', 'a lake'];
// the same pattern as SHOT_NAME in src/insights.ts
const SHOT_NAME = /screen[ _-]?(shot|capture|grab)|bildschirmfoto|captura de pantalla|capture d.écran|schermafbeelding|スクリーンショット|屏幕截图|截屏/i;
const repo = 'Xenova/siglip-base-patch16-256';
const tok = await AutoTokenizer.from_pretrained(repo), model = await SiglipTextModel.from_pretrained(repo, { dtype: 'q8' });
const unit = (v) => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s); return v.map((x) => x / s); };
const embs = [];
for (const t of LABELS) embs.push(unit(Float32Array.from((await model(tok([t], { padding: 'max_length', max_length: 64, truncation: true }))).pooler_output.data)));
const min = cosAt(0.001), shot = LABELS.indexOf('a screenshot');
for (const cache of process.argv.slice(2)) {
  const j = JSON.parse(fs.readFileSync(path.join(cache, 'siglip-256.json'), 'utf8'));
  let n = 0, named = 0, either = 0;
  const hits = [];
  j.embs.forEach((e, i) => {
    const s = embs.map((l) => dot(Float32Array.from(e), l)), best = s.indexOf(Math.max(...s));
    const looks = best === shot && s[best] >= min, name = SHOT_NAME.test(path.basename(j.files[i]));
    if (looks) { n++; hits.push(j.files[i]); }
    if (name) named++;
    if (looks || name) either++;
  });
  console.log(`${cache}: ${n} of ${j.embs.length} look like a screenshot (${(100 * n / j.embs.length).toFixed(1)}%), ${named} are named like one, ${either} either way${n && n <= 12 ? `: ${hits.map((f) => path.basename(f)).join(', ')}` : ''}`);
}
