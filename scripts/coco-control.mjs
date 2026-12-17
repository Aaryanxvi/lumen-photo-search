// Builds a control set for scripts/eval-search.mjs from COCO val2017 (everyday Flickr photos with object labels written
// by COCO's annotators, so nothing about it was tuned or labelled by us). Download val2017.zip and
// annotations_trainval2017.zip from https://cocodataset.org into a folder of their own and unzip them there, then:
//   node scripts/coco-control.mjs <coco folder> [photos=2500]   → eval/coco/list.json and eval/coco/labels.json
//   node scripts/eval-search.mjs embed eval/coco/list.json <cache>; ... score eval/coco/list.json <cache> eval/coco/labels.json
import fs from 'node:fs';
import path from 'node:path';
const [dir, n = '2500'] = process.argv.slice(2);
const ann = JSON.parse(fs.readFileSync(path.join(dir, 'annotations/instances_val2017.json'), 'utf8'));
const imgs = ann.images.sort((a, b) => a.id - b.id);
const step = Math.max(1, Math.floor(imgs.length / +n)), pick = imgs.filter((_, i) => i % step === 0).slice(0, +n);
const byId = new Map(pick.map((im) => [im.id, im]));
const NAME = { 'sports ball': 'ball', tv: 'television', 'cell phone': 'mobile phone', 'hair drier': 'hair dryer', remote: 'remote control', mouse: 'computer mouse', couch: 'sofa' };
const cover = new Map(); // `${cat}|${img}` → area fraction
for (const a of ann.annotations) {
  const im = byId.get(a.image_id); if (!im) continue;
  const k = `${a.category_id}|${a.image_id}`;
  cover.set(k, (cover.get(k) ?? 0) + a.area / (im.width * im.height));
}
const file = (im) => path.join(dir, 'val2017', im.file_name).replace(/\\/g, '/');
const labels = {};
for (const c of ann.categories) {
  const want = [], ignore = [];
  for (const im of pick) { const f = cover.get(`${c.id}|${im.id}`); if (f >= 0.02) want.push(file(im)); else if (f > 0) ignore.push(file(im)); }
  if (want.length) labels[NAME[c.name] ?? c.name] = { kind: 'visual', files: want, ignore };
}
fs.mkdirSync('eval/coco', { recursive: true });
fs.writeFileSync('eval/coco/list.json', JSON.stringify(pick.map(file)));
fs.writeFileSync('eval/coco/labels.json', JSON.stringify(labels));
console.log(pick.length, 'images,', Object.keys(labels).length, 'queries;', Object.entries(labels).map(([q, v]) => `${q} ${v.files.length}`).join(', '));
