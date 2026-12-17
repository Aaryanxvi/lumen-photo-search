// Face grouping benchmark, in Node, on the same code the app runs (src/faces.ts).
//   node scripts/eval-faces.mjs embed <lfw folder> <cache folder> [min photos per person = 8] [lone people = 600]
//       finds and describes the face in each photo of Labeled Faces in the Wild (one folder per person): every person
//       with at least that many photos, plus that many people with a single photo (strangers, who must stay apart)
//   node scripts/eval-faces.mjs group <cache folder> [same] [merge]
//       groups the faces as the app does (shuffled, in batches, as photos arrive) and scores the groups against the names
//   node scripts/eval-faces.mjs ask <cache folder>
//       "Same person?": how many of the pairs a question would be asked about are one person, by closeness
//   node scripts/eval-faces.mjs sweep <cache folder>
//       the same over a grid of the two thresholds
// The models are read from <cache folder>/../models (yunet.onnx, sface.onnx; see FACE_REPO in src/faces.ts).
import * as ort from 'onnxruntime-node';
import sharp from 'sharp';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CROP, DET, MERGE, MIN_SIDE, SAME, cropFor, decodeYunet, detInput, group, maybeSame, upright } from '../src/faces.ts';

const [cmd, a, b, c, d] = process.argv.slice(2);
const unit = (v) => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s) || 1; return v.map((x) => x / s); };

/** The faces of one image file, as the worker finds them: [{ box, score, emb }] */
export async function facesOf(file, det, rec) {
  const img = sharp(file).rotate(), { width: W, height: H } = await img.metadata();
  const s = DET / Math.max(W, H), w = Math.max(1, Math.round(W * s)), h = Math.max(1, Math.round(H * s));
  const small = await img.clone().resize(w, h, { fit: 'fill' }).extend({ right: DET - w, bottom: DET - h, background: '#000' }).ensureAlpha().raw().toBuffer();
  const out = await det.run({ input: new ort.Tensor('float32', detInput(small), [1, 3, DET, DET]) });
  const faces = [];
  for (const f of decodeYunet(out).filter((f) => Math.max(f.w, f.h) / s >= MIN_SIDE)) {
    const k = cropFor(f, s, W, H);
    const px = await img.clone().extract({ left: k.x, top: k.y, width: k.w, height: k.h }).resize(k.ow, k.oh, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
    const { fc1 } = await rec.run({ data: new ort.Tensor('float32', upright(px, k.ow, k.oh, k.pts), [1, 3, CROP, CROP]) });
    faces.push({ box: k.box, score: f.score, emb: unit(Float32Array.from(fc1.data)) });
  }
  return faces;
}
const models = async (dir) => Promise.all(['yunet', 'sface'].map((m) => ort.InferenceSession.create(join(dir, '..', 'models', `${m}.onnx`), { logSeverityLevel: 3 })));

if (cmd === 'embed') {
  const min = +(c ?? 8), lone = +(d ?? 600);
  mkdirSync(b, { recursive: true });
  const [det, rec] = await models(b);
  const people = readdirSync(a).map((name) => ({ name, files: readdirSync(join(a, name)) }));
  const pick = [...people.filter((p) => p.files.length >= min), ...people.filter((p) => p.files.length === 1).slice(0, lone)];
  const rows = [], embs = [];
  let missed = 0, t0 = performance.now(), n = 0;
  for (const p of pick) for (const f of p.files) {
    const faces = await facesOf(join(a, p.name, f), det, rec);
    n++;
    // LFW photos are cut around the person named: theirs is the face nearest the middle
    const mid = faces.sort((x, y) => Math.hypot(x.box[0] + x.box[2] / 2 - 0.5, x.box[1] + x.box[3] / 2 - 0.5) - Math.hypot(y.box[0] + y.box[2] / 2 - 0.5, y.box[1] + y.box[3] / 2 - 0.5))[0];
    if (!mid) { missed++; continue; }
    rows.push({ who: p.name, file: f, score: mid.score });
    embs.push(mid.emb);
  }
  const ms = (performance.now() - t0) / n;
  writeFileSync(join(b, 'faces.json'), JSON.stringify(rows));
  writeFileSync(join(b, 'faces.bin'), Buffer.concat(embs.map((e) => Buffer.from(e.buffer))));
  console.log(`${n} photos of ${pick.length} people: ${rows.length} faces found, ${missed} missed (${(100 * missed / n).toFixed(1)}%), ${ms.toFixed(0)} ms a photo`);
} else if (cmd === 'group' || cmd === 'sweep' || cmd === 'ask') {
  const rows = JSON.parse(readFileSync(join(a, 'faces.json'), 'utf8')), raw = readFileSync(join(a, 'faces.bin'));
  const all = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  // a fixed shuffle, so runs can be compared
  let seed = 7;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const order = rows.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) { const j = (rand() * (i + 1)) | 0; [order[i], order[j]] = [order[j], order[i]]; }
  const run = (same, merge) => {
    const faces = order.map((i) => ({ who: rows[i].who, box: [0, 0, 0, 0], score: rows[i].score, emb: all.subarray(i * 128, i * 128 + 128) }));
    let people = [], id = 0;
    const t0 = performance.now();
    for (let i = 0; i < faces.length; i += 500) people = group(faces.slice(0, i + 500), people, () => `p${++id}`, same, merge).people; // 500 new faces at a time
    const ms = performance.now() - t0;
    // B-cubed: for each face, how much of its group is the same person (precision), and how much of that person its group holds (recall)
    const byGroup = new Map(), byWho = new Map();
    for (const f of faces) { byGroup.set(f.person, [...(byGroup.get(f.person) ?? []), f]); byWho.set(f.who, (byWho.get(f.who) ?? 0) + 1); }
    let p = 0, r = 0;
    for (const g of byGroup.values()) {
      const n = new Map();
      for (const f of g) n.set(f.who, (n.get(f.who) ?? 0) + 1);
      for (const f of g) { p += n.get(f.who) / g.length; r += n.get(f.who) / byWho.get(f.who); }
    }
    p /= faces.length; r /= faces.length;
    // what the People list would show: groups of 3 or more, and how many of them mix two people
    const shown = [...byGroup.values()].filter((g) => g.length >= 3), mixed = shown.filter((g) => new Set(g.map((f) => f.who)).size > 1).length;
    const big = [...byWho].filter(([, n]) => n >= 3).length;
    return { same, merge, faces: faces.length, people: byWho.size, groups: byGroup.size, precision: +(100 * p).toFixed(1), recall: +(100 * r).toFixed(1), f: +(200 * p * r / (p + r)).toFixed(1), shown: shown.length, of: big, mixed, ms: Math.round(ms) };
  };
  if (cmd === 'ask') {
    // "Same person?": of the pairs of groups a question would be asked about, how many are one person. `min` is the
    // fewest faces a group needs to be asked about. A group is the person most of its faces are.
    const faces = order.map((i) => ({ who: rows[i].who, box: [0, 0, 0, 0], score: rows[i].score, emb: all.subarray(i * 128, i * 128 + 128) }));
    let people = [], id = 0;
    for (let i = 0; i < faces.length; i += 500) people = group(faces.slice(0, i + 500), people, () => `p${++id}`).people;
    const byGroup = new Map();
    for (const f of faces) byGroup.set(f.person, [...(byGroup.get(f.person) ?? []), f]);
    const who = new Map([...byGroup].map(([g, fs]) => { const n = new Map(); for (const f of fs) n.set(f.who, (n.get(f.who) ?? 0) + 1); return [g, [...n].sort((x, y) => y[1] - x[1])[0][0]]; }));
    // a question needs one of the two on the People list (3+ faces); `min` is the fewest faces the other needs
    const size = (g) => byGroup.get(g).length, pairs = maybeSame(faces, people, new Set(byGroup.keys()), [], 0.3).filter((p) => Math.max(size(p.a), size(p.b)) >= 3);
    const big = [...byGroup.values()].filter((fs) => fs.length >= 3).length;
    const out = [];
    for (const min of [1, 2, 3]) for (const lo of [0.35, 0.4, 0.45, 0.5, 0.55]) {
      const band = pairs.filter((p) => p.cos >= lo && Math.min(size(p.a), size(p.b)) >= min), right = band.filter((p) => who.get(p.a) === who.get(p.b)).length;
      out.push({ 'other has': min, ask: lo, asked: band.length, right, wrong: band.length - right, 'wrong per person listed': +((band.length - right) / big).toFixed(3) });
    }
    console.table(out);
    // people the grouping left in two or more groups (what a question could mend)
    const split = new Map();
    for (const [g, fs] of byGroup) if (fs.length >= 2) split.set(who.get(g), (split.get(who.get(g)) ?? 0) + 1);
    console.log('people in two or more groups of 2+ faces:', [...split.values()].filter((n) => n > 1).length);
  } else if (cmd === 'group') console.log(run(+(b ?? SAME), +(c ?? MERGE)));
  else console.table([0.4, 0.45, 0.5, 0.55, 0.6].flatMap((s) => [0, 0.05, 0.1].map((m) => run(s, +(s + m).toFixed(2)))));
} else console.log('usage: embed <lfw> <cache> [min] [lone] | group <cache> [same] [merge] | sweep <cache>');
