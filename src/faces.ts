// Faces: finding them in a photo, describing each with a short list of numbers, and grouping those into people.
// This file is the maths only (no canvas, no model), so the worker, the tests and the benchmark
// (scripts/eval-faces.mjs) all run the same code. Both models come from OpenCV's model zoo and may be used freely:
//   YuNet (face_detection_yunet_2023mar, MIT, 0.2 MB) finds faces and five points on each (eyes, nose, mouth corners);
//   SFace (face_recognition_sface_2021dec, Apache-2.0, 39 MB) turns a face, turned upright by those points, into 128 numbers.
// Two photos of one person give numbers that point the same way (a high cosine); grouping is built on that alone.
// Nothing here knows who anyone is: a group gets a name only when the user types one.
import type { Face } from './types';

export const FACE_V = 1;       // which version of this pipeline found a photo's faces; a higher one scans the photo again
export const DET = 640;        // YuNet's input: a 640 × 640 square, the photo scaled into its top-left corner
export const CROP = 112;       // SFace's input: the face, upright, 112 × 112
export const FACE_REPO = { det: 'opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx', rec: 'opencv/face_recognition_sface/resolve/main/face_recognition_sface_2021dec.onnx' };

/** A face YuNet found, in the pixels of its 640-pixel input: the box, how sure it is, and the five points (x, y each). */
export interface Det { x: number; y: number; w: number; h: number; score: number; pts: number[] }

/**
 * Reads YuNet's output. It answers on three grids (cells of 8, 16 and 32 pixels); each cell says whether a face is
 * centred there (`cls` × `obj`), and where its box and points are, relative to the cell.
 */
export function decodeYunet(out: Record<string, { data: ArrayLike<number> }>, min = MIN_SCORE): Det[] {
  const dets: Det[] = [];
  for (const s of [8, 16, 32]) {
    const cols = DET / s, cls = out[`cls_${s}`].data, obj = out[`obj_${s}`].data, box = out[`bbox_${s}`].data, kps = out[`kps_${s}`].data;
    for (let i = 0; i < cols * cols; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
      if (score < min) continue;
      const c = i % cols, r = (i / cols) | 0;
      const w = Math.exp(box[i * 4 + 2]) * s, h = Math.exp(box[i * 4 + 3]) * s;
      const pts: number[] = [];
      for (let k = 0; k < 5; k++) pts.push((kps[i * 10 + 2 * k] + c) * s, (kps[i * 10 + 2 * k + 1] + r) * s);
      dets.push({ x: (c + box[i * 4]) * s - w / 2, y: (r + box[i * 4 + 1]) * s - h / 2, w, h, score, pts });
    }
  }
  return nms(dets);
}

/** Keeps the surest box of each face: a box that overlaps a surer one by more than `iou` is the same face again. */
export function nms(dets: Det[], iou = 0.3): Det[] {
  const kept: Det[] = [];
  for (const d of [...dets].sort((a, b) => b.score - a.score)) {
    const same = kept.some((k) => {
      const ix = Math.max(0, Math.min(d.x + d.w, k.x + k.w) - Math.max(d.x, k.x)), iy = Math.max(0, Math.min(d.y + d.h, k.y + k.h) - Math.max(d.y, k.y));
      return (ix * iy) / (d.w * d.h + k.w * k.h - ix * iy) > iou;
    });
    if (!same) kept.push(d);
  }
  return kept;
}

// where the five points sit in SFace's 112 × 112 input (the layout its training faces were turned to)
const TEMPLATE = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041];
/**
 * The turn, scale and shift that best lays a face's five points on the template (least squares, no mirroring):
 * x' = a·x − b·y + tx, y' = b·x + a·y + ty.
 */
export function alignment(pts: number[]): [number, number, number, number] {
  let mx = 0, my = 0, nx = 0, ny = 0;
  for (let k = 0; k < 5; k++) { mx += pts[2 * k] / 5; my += pts[2 * k + 1] / 5; nx += TEMPLATE[2 * k] / 5; ny += TEMPLATE[2 * k + 1] / 5; }
  let a = 0, b = 0, d = 0;
  for (let k = 0; k < 5; k++) {
    const px = pts[2 * k] - mx, py = pts[2 * k + 1] - my, qx = TEMPLATE[2 * k] - nx, qy = TEMPLATE[2 * k + 1] - ny;
    a += px * qx + py * qy; b += px * qy - py * qx; d += px * px + py * py;
  }
  a /= d || 1; b /= d || 1;
  return [a, b, nx - (a * mx - b * my), ny - (b * mx + a * my)];
}

/**
 * The upright 112 × 112 face, as SFace wants it: red, green and blue planes one after another, values 0–255.
 * `rgba` is an image of `w` × `h` pixels that holds the face, `pts` its five points in that image. Each output pixel
 * is read from where it came from, blending the four pixels around that spot; outside the image is black.
 * ponytail: no smoothing when shrinking, so hand it an image where the face is at most a few hundred pixels wide.
 */
export function upright(rgba: ArrayLike<number>, w: number, h: number, pts: number[]): Float32Array {
  const [a, b, tx, ty] = alignment(pts), det = a * a + b * b || 1, n = CROP * CROP, out = new Float32Array(3 * n);
  for (let v = 0; v < CROP; v++) for (let u = 0; u < CROP; u++) {
    const X = u - tx, Y = v - ty, x = (a * X + b * Y) / det, y = (-b * X + a * Y) / det;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const at = (xi: number, yi: number, c: number) => (xi >= 0 && yi >= 0 && xi < w && yi < h ? rgba[(yi * w + xi) * 4 + c] : 0);
    for (let c = 0; c < 3; c++)
      out[c * n + v * CROP + u] = (1 - fx) * (1 - fy) * at(x0, y0, c) + fx * (1 - fy) * at(x0 + 1, y0, c) + (1 - fx) * fy * at(x0, y0 + 1, c) + fx * fy * at(x0 + 1, y0 + 1, c);
  }
  return out;
}

/**
 * The part of the photo to cut out for a face: a box twice the face's size around it, kept inside the photo, and the
 * size to shrink it to (the face then is at most about 160 pixels wide, so upright() has little shrinking left to do).
 * `d` is in detector pixels, `s` the scale the photo (`W` × `H`) was shrunk by to fit the detector.
 * `pts` are the face's five points inside the shrunk cut-out, `box` the face as fractions of the photo.
 */
export function cropFor(d: Det, s: number, W: number, H: number) {
  const side = (Math.max(d.w, d.h) / s) * 2, cx = (d.x + d.w / 2) / s, cy = (d.y + d.h / 2) / s;
  const x = Math.max(0, Math.round(cx - side / 2)), y = Math.max(0, Math.round(cy - side / 2));
  const w = Math.max(1, Math.min(W, Math.round(cx + side / 2)) - x), h = Math.max(1, Math.min(H, Math.round(cy + side / 2)) - y);
  const k = Math.min(1, 320 / Math.max(w, h)), ow = Math.max(1, Math.round(w * k)), oh = Math.max(1, Math.round(h * k));
  return {
    x, y, w, h, ow, oh,
    pts: d.pts.map((v, i) => (i % 2 ? (v / s - y) * (oh / h) : (v / s - x) * (ow / w))),
    box: [d.x / s / W, d.y / s / H, d.w / s / W, d.h / s / H] as [number, number, number, number],
  };
}

/** YuNet's input from an image's pixels: blue, green and red planes (it was trained on that order), values 0–255. */
export function detInput(rgba: ArrayLike<number>): Float32Array {
  const n = DET * DET, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) { out[i] = rgba[i * 4 + 2]; out[n + i] = rgba[i * 4 + 1]; out[2 * n + i] = rgba[i * 4]; }
  return out;
}

/* ---------------- which faces count, and grouping them into people ---------------- */
// Chosen on the benchmark (scripts/eval-faces.mjs; the numbers are in CLAUDE.md, "Face grouping").
export const MIN_SCORE = 0.7;  // YuNet's certainty that this is a face
export const MIN_SIDE = 40;    // pixels (of the photo as scanned): a smaller face says too little about whose it is
export const SAME = 0.5;       // cosine from which two faces are taken as one person (SFace's own line for "same" is 0.363)
export const MERGE = 0.6;      // cosine between two groups' averages from which they are one person
export const ASK = 0.45;       // …and from which the user is asked whether they are ("Same person?")

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const unit = (v: Float32Array) => { const n = Math.sqrt(dot(v, v)) || 1; return v.map((x) => x / n); };

/** Someone found in the photos. `name` is what the user called them; `hidden` keeps them off the People list. */
export interface Person { id: string; name?: string; hidden?: boolean }
/** A person with what grouping needs: the sum of their faces' numbers (its direction is their average face) and the count. */
interface Group { id: string; sum: Float32Array; n: number; named: boolean }

/**
 * Gives every face without a person one (`face.person`), and returns the people made or merged along the way.
 * - A new face joins the person whose average face it is closest to, if that is close enough (SAME).
 * - Otherwise it starts a new person, which later faces of this run can join.
 * - Then people whose averages are close enough (MERGE) become one. A person the user named is never merged into
 *   another named person: the user said they are different people.
 * `apart` lists pairs the user said are two people ("a|b", see `pairKey`): they are never merged, and neither is
 * whoever one of them is merged into. The pairs that still stand come back, with the ids of today's people.
 * `newId` makes an id for a new person. Order matters a little, so faces go in as given (oldest photo first is steady).
 * ponytail: every new face is compared with every person (n × people × 128 multiplications): a second or two for ten
 * thousand faces. An index over the averages is the upgrade for libraries far beyond that.
 */
export function group(faces: Face[], people: Person[], newId: () => string, same = SAME, merge = MERGE, apart: string[] = []): { people: Person[]; merged: Map<string, string>; apart: string[] } {
  const groups = new Map<string, Group>();
  const known = new Map(people.map((p) => [p.id, p]));
  const get = (id: string) => {
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { id, sum: new Float32Array(faces[0]?.emb.length ?? 128), n: 0, named: !!known.get(id)?.name }));
    return g;
  };
  const add = (g: Group, f: Face) => { for (let i = 0; i < g.sum.length; i++) g.sum[i] += f.emb[i]; g.n++; f.person = g.id; };
  for (const f of faces) if (f.person) add(get(f.person), f);
  const out = [...people];
  for (const f of faces) {
    if (f.person !== undefined) continue; // '' is "nobody": the user took this face out of a person
    let best: Group | undefined, top = same;
    for (const g of groups.values()) { const c = dot(f.emb, g.sum) / (Math.sqrt(dot(g.sum, g.sum)) || 1); if (c >= top) { top = c; best = g; } }
    if (!best) { const p = { id: newId() }; out.push(p); known.set(p.id, p); best = get(p.id); }
    add(best, f);
  }
  // merge people whose average faces agree; the larger (or the named) one takes the other in
  const merged = new Map<string, string>();
  const no = new Map<string, Set<string>>();
  const bar = (a: string, b: string) => { for (const [x, y] of [[a, b], [b, a]]) (no.get(x) ?? no.set(x, new Set()).get(x)!).add(y); };
  for (const k of apart) { const [a, b] = k.split('|'); bar(a, b); }
  for (let again = true; again;) {
    again = false;
    const gs = [...groups.values()].filter((g) => g.n).sort((a, b) => +b.named - +a.named || b.n - a.n), us = gs.map((g) => unit(g.sum));
    const gone = new Set<number>();
    for (let i = 0; i < gs.length; i++) {
      if (gone.has(i)) continue;
      for (let j = i + 1; j < gs.length; j++) {
        if (gone.has(j) || gs[j].named || no.get(gs[i].id)?.has(gs[j].id) || dot(us[i], us[j]) < merge) continue;
        for (const x of no.get(gs[j].id) ?? []) bar(gs[i].id, x); // whoever the smaller one is not, the larger one is not either
        for (let k = 0; k < gs[i].sum.length; k++) gs[i].sum[k] += gs[j].sum[k];
        gs[i].n += gs[j].n;
        us[i] = unit(gs[i].sum);
        merged.set(gs[j].id, gs[i].id);
        groups.delete(gs[j].id);
        gone.add(j);
        again = true; // the average moved: look once more
      }
    }
  }
  if (merged.size) {
    const to = (id: string): string => (merged.has(id) ? to(merged.get(id)!) : id);
    for (const f of faces) if (f.person) f.person = to(f.person);
  }
  const left = new Set<string>();
  for (const [a, s] of no) for (const b of s) if (groups.has(a) && groups.has(b)) left.add(pairKey(a, b));
  return { people: out.filter((p) => !merged.has(p.id)), merged, apart: [...left] };
}

/**
 * The faces of a video, one per person: its stills show the same people again and again, and grouping counts faces,
 * so 60 stills of one child would outweigh every photo of them. The clearest face (sure × large) of each run of faces
 * at least SAME alike is kept, with the second of its still (`t`). Faces of one person in very different poses may
 * stay apart here; grouping then puts them together as it does across photos.
 */
export function oneEach(faces: Face[], same = SAME): Face[] {
  const q = (f: Face) => f.score * Math.max(f.box[2], f.box[3]);
  const kept: Face[] = [];
  for (const f of [...faces].sort((a, b) => q(b) - q(a))) if (kept.every((k) => dot(k.emb, f.emb) < same)) kept.push(f);
  return kept;
}

/** Two people's ids as one key, the same whichever comes first. */
export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Pairs of people who may be one: their average faces are close (ASK), though not close enough to be merged unasked.
 * Closest first. One of the two must be in `listed` (the caller's People list); the other may be a face seen once,
 * which is where most of the right answers are. Two named people are never a pair, nor is a pair in `apart` (the
 * user already said no). On the benchmark (scripts/eval-faces.mjs ask): from 0.45, 31 pairs are asked about among 827
 * groups and 10 are one person, of the 12 a question could mend; from 0.4, 123 and 11; from 0.5, 9 and 5.
 * ponytail: every listed person against every group (people × groups × 128 multiplications), worked out when the
 * People panel is drawn: ~0.1 s for 200 people and 5,000 groups. Keep the averages between runs if that shows.
 */
export function maybeSame(faces: Face[], people: Person[], listed: Set<string>, apart: string[] = [], ask = ASK): { a: string; b: string; cos: number }[] {
  const sums = new Map<string, Float32Array>();
  for (const f of faces) {
    if (!f.person) continue;
    let s = sums.get(f.person);
    if (!s) sums.set(f.person, (s = new Float32Array(f.emb.length)));
    for (let i = 0; i < s.length; i++) s[i] += f.emb[i];
  }
  const named = new Set(people.filter((p) => p.name).map((p) => p.id)), no = new Set(apart);
  // listed people first, so the outer loop can stop after them
  const ids = [...sums.keys()].sort((a, b) => +listed.has(b) - +listed.has(a)), us = ids.map((id) => unit(sums.get(id)!)), out: { a: string; b: string; cos: number }[] = [];
  for (let i = 0; i < ids.length && listed.has(ids[i]); i++) for (let j = i + 1; j < ids.length; j++) {
    if ((named.has(ids[i]) && named.has(ids[j])) || no.has(pairKey(ids[i], ids[j]))) continue;
    const cos = dot(us[i], us[j]);
    if (cos >= ask) out.push({ a: ids[i], b: ids[j], cos });
  }
  return out.sort((x, y) => y.cos - x.cos);
}
