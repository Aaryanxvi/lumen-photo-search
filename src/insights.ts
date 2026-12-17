// Pure statistics over the indexed photos. No DOM, so it is easy to test.
import { cosAt, dot } from './search';

const DAY = 864e5;
type Dated = { path: string; taken: number };
type Placed = Dated & { lat?: number; lon?: number };

const midnight = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return +d; };

/** 53 weeks of daily counts, Monday first, ending on the Sunday of the week containing `now`. */
export function calendar(times: number[], now = Date.now()) {
  const end = new Date(midnight(now));
  end.setDate(end.getDate() + 6 - ((end.getDay() + 6) % 7));
  const start = new Date(end);
  start.setDate(end.getDate() - 370);
  const days = Array.from({ length: 371 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return { d, n: 0 };
  });
  for (const t of times) {
    const i = Math.round((midnight(t) - +start) / DAY);
    if (i >= 0 && i < days.length) days[i].n++;
  }
  return days;
}

/** Contribution-graph level 0–4, relative to the busiest cell. */
export const level = (n: number, max: number) => (n <= 0 || max <= 0 ? 0 : Math.min(4, Math.ceil((n / max) * 4)));

/** 7×24 counts, Monday first. */
export function weekHour(times: number[]) {
  const g = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  for (const t of times) { const d = new Date(t); g[(d.getDay() + 6) % 7][d.getHours()]++; }
  return g;
}

export const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

export interface Place { lat: number; lon: number; paths: string[] }
/**
 * Photos grouped into places: each photo joins the first place whose centre is within `radiusKm`, else starts a new one.
 * ponytail: greedy, O(photos × places); fine for thousands of places. A spatial index is the upgrade for huge libraries.
 */
export function places(ps: Placed[], radiusKm = 25): Place[] {
  const out: { la: number; lo: number; lat: number; lon: number; paths: string[] }[] = [];
  for (const p of ps) {
    if (p.lat == null || p.lon == null) continue;
    let c = out.find((x) => km(x, { lat: p.lat!, lon: p.lon! }) <= radiusKm);
    if (!c) out.push((c = { la: 0, lo: 0, lat: p.lat, lon: p.lon, paths: [] }));
    c.la += p.lat; c.lo += p.lon; c.paths.push(p.path);
    c.lat = c.la / c.paths.length; c.lon = c.lo / c.paths.length;
  }
  return out
    .map((c) => ({ lat: c.lat, lon: c.lon, paths: c.paths }))
    .sort((a, b) => b.paths.length - a.paths.length);
}

export interface Trip { start: number; end: number; paths: string[] }
/**
 * Trips: runs of photos with no gap longer than `gapH` hours, spanning 2+ calendar days, with `minN`+ photos.
 * When location data exists, the run must also be mostly more than `awayKm` from home (the most-photographed place).
 */
export function trips(ps: Placed[], { gapH = 36, minN = 15, awayKm = 80 } = {}): Trip[] {
  const s = [...ps].sort((a, b) => a.taken - b.taken);
  const home = places(s)[0];
  const runs: Placed[][] = [];
  for (const p of s) {
    const run = runs.at(-1);
    if (run && p.taken - run.at(-1)!.taken <= gapH * 36e5) run.push(p);
    else runs.push([p]);
  }
  return runs
    .filter((r) => {
      if (r.length < minN || new Set(r.map((p) => midnight(p.taken))).size < 2) return false;
      const geo = r.filter((p) => p.lat != null && p.lon != null);
      if (!home || !geo.length) return true;
      const away = geo.filter((p) => km(home, { lat: p.lat!, lon: p.lon! }) > awayKm).length;
      return away >= geo.length / 2;
    })
    .map((r) => ({ start: r[0].taken, end: r.at(-1)!.taken, paths: r.map((p) => p.path) }))
    .sort((a, b) => b.start - a.start);
}

/** `k` items spread evenly through a list (first and last included). */
export const spread = <T>(xs: T[], k: number) =>
  xs.length <= k ? [...xs] : Array.from({ length: k }, (_, i) => xs[Math.round((i * (xs.length - 1)) / (k - 1))]);

type Embedded = Dated & { emb: Float32Array; size: number };
/** Cosine at which two files of the same size are the same picture (a copy decodes to the same pixels: cosine ≈ 1). */
const COPY = 0.99;
/**
 * Near-duplicate sets: photos taken close together whose embeddings are almost identical.
 * Each photo is compared with its next `window` neighbours in time, and with every photo taken within
 * `withinMs` of it (copies often share a timestamp), capped at `cap` comparisons.
 * Copies whose date changed (an edited or re-saved copy loses its EXIF date) are found by a second pass:
 * random-hyperplane hashing puts near-identical embeddings in the same bucket, and only buckets are compared.
 * ponytail: O(n·window + bucket pairs), not all pairs; 4 tables × 10 bits, buckets capped at 300.
 * A set is mostly *similar shots* (burst frames, re-crops), which only the user can choose between. `copies` are the
 * members that are true copies of the one kept (same size in bytes, the same picture): only those are offered as waste.
 * A RAW and the camera's JPEG of it (same folder and name, other extension) are one photo, never a set.
 */
// `min`: SigLIP cosine for near-identical photos (re-crops, re-saves, burst shots of one scene), checked on real screenshots
export function duplicates(ps: Embedded[], { window = 8, withinMs = 120_000, cap = 200, min = 0.94 } = {}) {
  const s = [...ps].sort((a, b) => a.taken - b.taken || a.path.localeCompare(b.path));
  const parent = s.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const stem = s.map((p) => p.path.replace(/\.[^./]+$/, '').toLowerCase());
  const join = (i: number, j: number) => { if (find(i) !== find(j) && stem[i] !== stem[j] && dot(s[i].emb, s[j].emb) >= min) parent[find(j)] = find(i); };
  for (let i = 0; i < s.length; i++)
    for (let j = i + 1; j < s.length && j <= i + cap && (j <= i + window || s[j].taken - s[i].taken <= withinMs); j++) join(i, j);
  // second pass, independent of dates
  const dims = s[0]?.emb.length ?? 0;
  let seed = 0x5eed;
  const rand = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 - 0.5; };
  for (let table = 0; table < 4; table++) {
    const planes = Array.from({ length: 10 }, () => Float32Array.from({ length: dims }, rand));
    const buckets = new Map<number, number[]>();
    s.forEach((p, i) => {
      let key = 0;
      planes.forEach((pl, b) => { if (dot(p.emb, pl) > 0) key |= 1 << b; });
      (buckets.get(key) ?? buckets.set(key, []).get(key)!).push(i);
    });
    for (const b of buckets.values()) {
      const m = b.slice(0, 300);
      for (let x = 0; x < m.length; x++) for (let y = x + 1; y < m.length; y++) join(m[x], m[y]);
    }
  }
  const size = new Map(s.map((p) => [p.path, p.size]));
  const sets = new Map<number, Embedded[]>();
  s.forEach((p, i) => { const r = find(i); (sets.get(r) ?? sets.set(r, []).get(r)!).push(p); });
  const out = [...sets.values()].filter((g) => g.length > 1).map((g) => {
    const keep = g.reduce((a, b) => (b.size > a.size ? b : a)); // the largest file
    const copies = g.filter((p) => p !== keep && p.size === keep.size && dot(p.emb, keep.emb) >= COPY).map((p) => p.path);
    return { keep: keep.path, paths: g.map((p) => p.path), copies, bytes: copies.reduce((t, p) => t + size.get(p)!, 0) };
  });
  return out.sort((a, b) => b.paths.length - a.paths.length);
}

/* ---------- free up space: photos the user likely doesn't need ---------- */
// what phones and computers name their screenshots, in a few languages
const SHOT_NAME = /screen[ _-]?(shot|capture|grab)|bildschirmfoto|captura de pantalla|capture d.écran|schermafbeelding|スクリーンショット|屏幕截图|截屏/i;
/** Videos from this size up are listed under "Large videos". */
export const LARGE_VIDEO = 50e6;
type Sized = { path: string; name: string; size: number; taken: number; camera?: string; video?: unknown };
/**
 * What "Free up space" offers, each with the bytes it would free:
 * - `dupes`: the extra copies in each set of duplicates (the one to keep stays);
 * - `shots`: screenshots. A file named like one, or a picture no camera took that looks like one (`shotLike`, from
 *   the search model); never a photo the user put in an album (`wanted`). Newest first.
 * - `videos`: videos of LARGE_VIDEO or more, largest first. They are offered, not assumed unwanted, so they are
 *   not part of `bytes`, the headline ("Free up 6.3 GB"): that counts duplicates and screenshots, each file once.
 */
export function freeable(ps: Sized[], dups: { copies: string[] }[], shotLike: Set<string>, wanted: Set<string>) {
  const size = new Map(ps.map((p) => [p.path, p.size]));
  const part = (paths: string[]) => ({ paths, bytes: paths.reduce((t, p) => t + (size.get(p) ?? 0), 0) });
  const dupes = dups.flatMap((s) => s.copies); // true copies only: similar shots are never offered as waste
  const shots = ps
    .filter((p) => !p.video && !wanted.has(p.path) && (SHOT_NAME.test(p.name) || (!p.camera && shotLike.has(p.path))))
    .sort((a, b) => b.taken - a.taken).map((p) => p.path);
  const videos = ps.filter((p) => p.video && p.size >= LARGE_VIDEO).sort((a, b) => b.size - a.size).map((p) => p.path);
  return { dupes: part(dupes), shots: part(shots), videos: part(videos), bytes: part([...new Set([...dupes, ...shots])]).bytes };
}

/** Assign each photo to its best-matching label, if the match is strong enough (by default a 0.1% chance by SigLIP). */
export function collections<L extends { name: string; emb: Float32Array }>(ps: { path: string; emb: Float32Array }[], labels: L[], min = cosAt(0.001)) {
  const out = new Map<string, { path: string; score: number }[]>(labels.map((l) => [l.name, []]));
  for (const p of ps) {
    let best = -1, at = -1;
    labels.forEach((l, i) => { const s = dot(p.emb, l.emb); if (s > best) { best = s; at = i; } });
    if (at >= 0 && best >= min) out.get(labels[at].name)!.push({ path: p.path, score: best });
  }
  return [...out]
    .map(([name, hits]) => ({ name, paths: hits.sort((a, b) => b.score - a.score).map((h) => h.path) }))
    .filter((c) => c.paths.length)
    .sort((a, b) => b.paths.length - a.paths.length);
}

/** What the user changed about the collections: ones taken off the list, and photos taken out of one or put into one (by collection name). */
export interface CollFix { hidden: string[]; out: Record<string, string[]>; in: Record<string, string[]> }
/** The collections with the user's corrections. Photos put in come first; `has` says whether a photo is still there. */
export function fixCollections(cs: { name: string; paths: string[] }[], fix: CollFix, has: (path: string) => boolean) {
  const by = new Map(cs.map((c) => [c.name, c.paths]));
  for (const name of Object.keys(fix.in)) if (!by.has(name)) by.set(name, []); // a collection only the user filled
  return [...by]
    .filter(([name]) => !fix.hidden.includes(name))
    .map(([name, paths]) => {
      const out = new Set(fix.out[name]), mine = new Set(paths);
      return { name, paths: [...(fix.in[name] ?? []).filter((p) => has(p) && !mine.has(p)), ...paths.filter((p) => !out.has(p))] };
    })
    .filter((c) => c.paths.length)
    .sort((a, b) => b.paths.length - a.paths.length);
}
