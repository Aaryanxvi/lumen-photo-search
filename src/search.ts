import { CENTROID } from './data/centroid.ts';
import { CENTROID_SHARP } from './data/centroid-sharp.ts';
// Ranking. Embeddings are unit length, so cosine similarity is a plain dot product.
export const dot = (a: Float32Array, b: Float32Array) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

export interface Hit<T> { item: T; score: number }

type Searchable = { emb: Float32Array; video?: { frames: Float32Array[] } };
/** How well an item matches `q`: a video scores by its best-matching frame. */
export const score = (item: Searchable, q: Float32Array) =>
  item.video?.frames.length ? Math.max(...item.video.frames.map((f) => dot(f, q))) : dot(item.emb, q);
/** For a video, the frame that matches `q` best (its index in `video.times`). */
export const bestFrame = (item: { video?: { frames: Float32Array[] } }, q: Float32Array) => {
  const f = item.video?.frames ?? [];
  let at = 0;
  f.forEach((e, i) => { if (dot(e, q) > dot(f[at], q)) at = i; });
  return at;
};

/** Items sorted by similarity to `q`, best first. */
export const rank = <T extends Searchable>(items: T[], q: Float32Array): Hit<T>[] =>
  items.map((item) => ({ item, score: score(item, q) })).sort((a, b) => b.score - a.score);

/*
 * SigLIP rates each photo–text pair with a calibrated chance that they match: sigmoid(scale · cosine + bias), with
 * scale and bias taken from the model's weights (logit_scale, logit_bias). Unlike raw CLIP scores this means the same
 * thing in any library, so "is this a match?" has an answer.
 */
/** What results() needs to know about a model: its calibration, and its average caption (see CENTROID). */
export interface Model { scale: number; bias: number; centroid: Float32Array }
/** The search model, google/siglip-base-patch16-256. */
export const BASE: Model = { scale: Math.exp(4.712882), bias: -12.928255, centroid: CENTROID };
/** Sharper search, google/siglip2-large-patch16-256 (used once every photo has its embedding). */
export const SHARP: Model = { scale: Math.exp(4.682591), bias: -16.347614, centroid: CENTROID_SHARP };
export const chance = (cos: number, m = BASE) => 1 / (1 + Math.exp(-(m.scale * cos + m.bias)));
/** The cosine at which the chance of a match reaches `p`. */
export const cosAt = (p: number, m = BASE) => (Math.log(p / (1 - p)) - m.bias) / m.scale;

/**
 * The cutoff for scores without a calibrated chance (CLIP: other-language search and "find similar"):
 * hits above `min` and within `band` of the best, but at least `least`.
 */
export const cutoffAbove = (hits: Hit<unknown>[], min: number, band = 1, least = 1) => {
  let n = 0;
  while (n < hits.length && hits[n].score >= min && hits[n].score >= hits[0].score - band) n++;
  return Math.min(hits.length, Math.max(n, least));
};

/* ---------- text read from photos ---------- */
/** The words of a text, lowercased, with a plural ending dropped ("maps" → "map", "entries" → "entry"). */
export const terms = (t: string) =>
  t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/ies$/, 'y').replace(/([^s])s$/, '$1') : w));
const cache = new Map<string, string[]>(); // ponytail: one entry per distinct photo text, never evicted (a few MB for 10k screenshots)
const termsOf = (t: string) => { let x = cache.get(t); if (!x) { x = terms(t); cache.set(t, x); } return x; };
/**
 * Whether the text holds the query as a phrase of whole words ("map" is not in "roadmap"; "maps" is): its words in
 * order, with at most GAP other words between neighbours ("first order logic" is in "first-order predicate logic").
 */
const GAP = 3;
export const hasPhrase = (text: string | undefined, q: string) => {
  const qt = terms(q), d = text ? termsOf(text) : [];
  if (!qt.length) return false;
  const rest = (at: number, k: number): boolean => {
    if (k === qt.length) return true;
    // ponytail: plain backtracking, at most (GAP + 1) tries per query word; fine for search-box queries of a few words
    for (let j = at; j < d.length && j <= at + GAP; j++) if (d[j] === qt[k] && rest(j + 1, k + 1)) return true;
    return false;
  };
  for (let i = 0; i < d.length; i++) if (d[i] === qt[0] && rest(i + 1, 1)) return true;
  return false;
};
/** A video's text: what each still says, each different text once, in order. */
export const joinTexts = (ts: string[]) => [...new Set(ts.map((t) => t.trim()).filter(Boolean))].join('\n');
/** For a video, the first still whose text holds the query as a phrase (its index in `video.times`), or -1. */
export const textFrame = (item: { video?: { texts?: string[] } }, q: string) => item.video?.texts?.findIndex((t) => hasPhrase(t, q)) ?? -1;

/*
 * How results are chosen (tuned with scripts/eval-search.mjs on screenshots, then checked on held-out queries, a second
 * screenshot library, a real camera roll and COCO photos; see CLAUDE.md "Decisions"):
 * - Similarity is measured after removing part of what every caption shares (CENTROID), which stops busy photos
 *   from loosely matching every query (cross-domain similarity local scaling, simplified to one fixed vector).
 * - Look-alike matches: at least a 0.03% chance by SigLIP, and either within 0.03 of the best match or standing far
 *   out from the rest of the library (a robust z-score of 5, and within 3 of the best one's), so a broad query
 *   ("terminal", "group of people") keeps all its strong matches and a vague one keeps few.
 * - Photos whose text holds the query as a phrase always show; when some do, look-alikes must also stand out
 *   from the library (z ≥ 3.5), since the words the user typed are then literally in their photos.
 * - Text matches rank 2 standard deviations higher than they look, so a photo that clearly shows the query and
 *   one that says it end up side by side. A phrase is the query's words in order with up to three other words in
 *   between (GAP). (Matching all the words in any order, anywhere or within a few words, was tried: it cost precision.)
 * - Fewer than 30 photos (a date or place filter) say little about the library: then only the chance and the
 *   distance to the best match count, and the spread is taken as 0.02, about what it is in every library measured.
 * - When no photo passes, nothing is shown and the page says so ("Show more" still lists the closest photos). Until
 *   2026-12-09 the single closest photo was shown instead; over the 214 labelled queries it never was when there was
 *   something to find, so it only ever put a wrong photo under a search with no match. (Sharper search keeps that
 *   photo for now: searchItems in main.ts says why.)
 */
const MIN_CHANCE = 0.0003, BAND = 0.03, STRONG_Z = 5, NEAR_TOP_Z = 3, TEXT_Z = 3.5, PHRASE_BONUS = 2, GENERIC = 0.75;
const MIN_POOL = 30, TYPICAL_SD = 0.02;
const median = (xs: Float64Array) => { const s = Float64Array.from(xs).sort(); return s[s.length >> 1]; };
/** Every item, closest to `q` first, by the corrected similarity results() ranks look-alikes by (for "Show more"). */
export const closest = <T extends Searchable>(items: T[], q: Float32Array, model = BASE) =>
  items.map((item) => ({ item, s: score(item, q) - GENERIC * dot(item.emb, model.centroid) })).sort((a, b) => b.s - a.s).map((x) => x.item);

/** Search results, best first: photos that look like the query, and photos whose text contains it. */
export function results<T extends Searchable & { text?: string }>(items: T[], q: Float32Array, query: string, model = BASE): T[] {
  if (!items.length) return [];
  // ranked by similarity minus GENERIC × similarity to the average caption; the chance of a match uses the plain similarity
  const hits = items.map((item) => { const raw = score(item, q); return { item, raw, score: raw - GENERIC * dot(item.emb, model.centroid) }; })
    .sort((a, b) => b.score - a.score);
  const big = items.length >= MIN_POOL;
  const v = Float64Array.from(hits, (h) => h.score), m = median(v);
  const sd = big ? 1.4826 * median(v.map((x) => Math.abs(x - m))) || 1e-3 : TYPICAL_SD;
  const phrase = hits.map((h) => hasPhrase(h.item.text, query));
  const anyPhrase = phrase.some(Boolean);
  const zMin = big && anyPhrase ? TEXT_Z : -Infinity, zTop = (v[0] - m) / sd, zFar = big ? Math.max(STRONG_Z, zTop - NEAR_TOP_Z) : Infinity;
  const shown = hits
    .map((h, i) => {
      const z = (v[i] - m) / sd;
      const looks = chance(h.raw, model) >= MIN_CHANCE && z >= zMin && (v[i] >= v[0] - BAND || z >= zFar);
      return { item: h.item, show: looks || phrase[i], k: z + (phrase[i] ? PHRASE_BONUS : 0) };
    })
    .filter((x) => x.show)
    .sort((a, b) => b.k - a.k)
    .map((x) => x.item);
  return shown;
}

/* ---------- one-sentence filters: "beach photos from 2024", "receipts last month", "sunsets in Lisbon" ---------- */
export interface Query {
  text: string;            // what is left to match by content
  shown: string;           // the same words as typed, for the results heading (`text` drops filler such as "in", "of")
  from?: number;           // inclusive, ms
  to?: number;             // exclusive, ms
  month?: number;          // 0–11, when a month is named without a year
  place?: string;          // a place name the caller recognised
  people: string[];        // people the caller recognised, each as it reads on its label
  labels: string[];        // human-readable filters, for the results heading
  raw: string[];           // the words each label came from, as typed ("in lisbon" for Lisbon), to take one out again
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const monthIndex = (m: string) => MONTHS.findIndex((x) => x.startsWith(m.slice(0, 3)));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const none = (_: string): string | undefined => undefined;
/**
 * Pulls date, place and people filters out of a plain-language query.
 * `isPlace` says whether a phrase names one of the user's places (so "dog in snow" is not read as a place),
 * `isPerson` whether it names someone in their photos; both answer with the name as it should read.
 */
export function parseQuery(q: string, now = Date.now(), isPlace = none, isPerson = none): Query {
  const out: Query = { text: '', shown: '', people: [], labels: [], raw: [] };
  let s = ` ${q.toLowerCase().replace(/\s+/g, ' ').trim()} `;
  const take = (re: RegExp, fn: (m: RegExpMatchArray) => void) => {
    const m = s.match(re);
    if (!m) return;
    const n = out.labels.length;
    fn(m);
    s = s.replace(re, ' ');
    for (let i = n; i < out.labels.length; i++) out.raw.push(m[0].trim());
  };
  const d = new Date(now), Y = d.getFullYear(), M = d.getMonth();
  const range = (a: Date, b: Date, label: string) => { out.from = +a; out.to = +b; out.labels.push(label); };

  take(/ (?:from |in |during |taken in )?(?:last|past) year /, () => range(new Date(Y - 1, 0), new Date(Y, 0), String(Y - 1)));
  take(/ (?:from |in )?this year /, () => range(new Date(Y, 0), new Date(Y + 1, 0), String(Y)));
  take(/ (?:from |in )?last month /, () => range(new Date(Y, M - 1), new Date(Y, M), new Date(Y, M - 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })));
  take(/ (?:from |in )?this month /, () => range(new Date(Y, M), new Date(Y, M + 1), new Date(Y, M).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })));
  take(/ (?:from |in |during |taken in )?(?:the )?(?:last|past) week /, () => range(new Date(Y, M, d.getDate() - 7), new Date(Y, M, d.getDate() + 1), 'Past week'));
  take(/ (?:from )?yesterday /, () => range(new Date(Y, M, d.getDate() - 1), new Date(Y, M, d.getDate()), 'Yesterday'));
  take(/ (?:from )?today /, () => range(new Date(Y, M, d.getDate()), new Date(Y, M, d.getDate() + 1), 'Today'));
  take(new RegExp(` (?:from |in |during |taken in )?${MON} (19\\d\\d|20\\d\\d) `), (m) => {
    const mi = monthIndex(m[1]);
    range(new Date(+m[2], mi), new Date(+m[2], mi + 1), `${cap(MONTHS[mi])} ${m[2]}`);
  });
  take(/ (?:from |in |during |taken in )?(19\d\d|20\d\d) /, (m) => range(new Date(+m[1], 0), new Date(+m[1] + 1, 0), m[1]));
  take(new RegExp(` (?:from |in |during |taken in )${MON} `), (m) => { out.month = monthIndex(m[1]); out.labels.push(cap(MONTHS[out.month])); });

  // places: "in Lisbon", "at Brighton", "from Goa" — longest phrase first, only when the caller recognises it
  const words = s.trim().split(' ');
  for (let i = 0; i < words.length && !out.place; i++) {
    if (!['in', 'at', 'from', 'near'].includes(words[i])) continue;
    for (let n = Math.min(3, words.length - i - 1); n >= 1; n--) {
      const name = isPlace(words.slice(i + 1, i + 1 + n).join(' '));
      if (name) { out.place = name; out.labels.push(name); out.raw.push(words.slice(i, i + n + 1).join(' ')); words.splice(i, n + 1); break; }
    }
  }
  // a place with no "in": only when it is all that is left of the sentence ("san francisco", "lisbon 2024")
  // ponytail: a town named like a word ("Nice", "Bath") then filters instead of searching; "in" stays the only way inside a longer sentence
  const bare = !out.place && isPlace(words.join(' '));
  if (bare) { out.place = bare; out.labels.push(bare); out.raw.push(words.join(' ')); words.length = 0; }
  // people: a name anywhere in the sentence ("mum at the wedding", "alice and bob"), longest phrase first
  // ponytail: a name that is also a word ("Rose") always reads as the person; add quotes for the word if that bites
  for (let i = 0; i < words.length; i++)
    for (let n = Math.min(3, words.length - i); n >= 1; n--) {
      const name = isPerson(words.slice(i, i + n).join(' '));
      if (!name) continue;
      const lead = i > 0 && ['with', 'and', 'of'].includes(words[i - 1]) ? 1 : 0; // "dog with alice", "alice and bob"
      out.people.push(name); out.labels.push(name); out.raw.push(words.slice(i - lead, i + n).join(' '));
      words.splice(i - lead, n + lead);
      i -= lead + 1; // the word now in this spot is looked at next
      break;
    }
  out.shown = words.join(' ');
  out.text = words.join(' ')
    .replace(/\b(photos?|pictures?|pics|images?|shots?|taken|of|from|in)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return out;
}

// camera makers whose name alone is a camera search ("canon", "fujifilm"); "apple" and "google" are left out: they are
// also things people photograph
const BRANDS = new Set(['canon', 'nikon', 'sony', 'fujifilm', 'fuji', 'olympus', 'panasonic', 'lumix', 'leica', 'pentax', 'ricoh', 'hasselblad', 'gopro', 'dji', 'iphone', 'pixel', 'galaxy', 'samsung']);
const words = (s: string) => s.toLowerCase().split(/[\s_.\-()]+/).filter(Boolean);
/**
 * Photos the query names by file or by camera, which look-alike search cannot find ("IMG_4001", "DSC 0042", "canon r6"):
 * a file name holding the query's words in a row, when the query has a digit or is the whole name; a camera holding
 * every query word, when one of them has a digit or is a maker's name.
 */
export function byFile<P extends { name: string; camera?: string }>(ps: P[], text: string): P[] {
  const q = words(text);
  if (!q.length || q.join('').length < 3) return [];
  const digit = q.some((w) => /\d/.test(w)), brand = q.some((w) => BRANDS.has(w));
  const inRow = (hay: string[]) => hay.some((_, i) => q.every((w, k) => hay[i + k] === w));
  return ps.filter((p) => {
    const stem = words(p.name.replace(/\.[^.]+$/, ''));
    if ((digit && inRow(stem)) || stem.join(' ') === q.join(' ')) return true;
    const cam = p.camera ? words(p.camera) : [];
    return (digit || brand) && cam.length > 0 && q.every((w) => cam.includes(w));
  });
}

/** Whether a photo passes the date filters of a parsed query. */
export const inDates = (q: Query, taken: number) =>
  (q.from == null || taken >= q.from) && (q.to == null || taken < q.to) && (q.month == null || new Date(taken).getMonth() === q.month);
