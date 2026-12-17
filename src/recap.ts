// Your year in photos: the year's numbers (recap(), pure and tested) and the cards drawn from them on a canvas.
// Everything is worked out and drawn on this device; a card leaves it only when the user shares or downloads it.
import { fmt } from './util';
import { art, PARTS, type Scene } from './recapart';

const DAY = 864e5;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export interface Named { name: string; n: number; path: string; box?: number[] } // box: a face in the photo, as fractions [x, y, w, h]
export interface Recap {
  year: number;
  photos: number;            // photos and videos taken that year
  videos: number;
  days: number;              // days with at least one
  streak: number;            // the longest run of days in a row with one
  months: number[];          // per month, January first
  topMonth: number;
  hours: number[];           // per hour of the day
  peakDay: number;           // the weekday (Monday = 0) and hour most were taken at
  peakHour: number;
  day?: { t: number; n: number; paths: string[] }; // the busiest day, with up to four of its photos
  places: Named[];           // the five most photographed, most first
  placeN: number;            // how many places in all
  people: Named[];
  cover: string[];           // up to nine photos spread through the year
}

type Dated = { path: string; taken: number; video?: unknown };
const spreadOf = <T>(xs: T[], k: number) => (xs.length <= k ? [...xs] : Array.from({ length: k }, (_, i) => xs[Math.round((i * (xs.length - 1)) / (k - 1))]));

/**
 * One year of a library in numbers. `place` and `people` name where a photo was taken and who is in it; `show` says
 * whether a photo may stand on a card (not a screenshot or a scan). If none may, any photo of the year will do.
 */
export function recap<P extends Dated>(all: P[], year: number, o: { place(p: P): string | undefined; people(p: P): string[]; show(p: P): boolean }): Recap {
  const ps = all.filter((p) => new Date(p.taken).getFullYear() === year).sort((a, b) => a.taken - b.taken);
  const fit = ps.filter((p) => !p.video && o.show(p)), pool = fit.length ? fit : ps;
  const months = new Array<number>(12).fill(0), hours = new Array<number>(24).fill(0), week = new Array<number>(7 * 24).fill(0);
  const byDay = new Map<number, P[]>();
  for (const p of ps) {
    const d = new Date(p.taken), day = +new Date(d.getFullYear(), d.getMonth(), d.getDate());
    months[d.getMonth()]++;
    hours[d.getHours()]++;
    week[((d.getDay() + 6) % 7) * 24 + d.getHours()]++;
    (byDay.get(day) ?? byDay.set(day, []).get(day)!).push(p);
  }
  const days = [...byDay.keys()].sort((a, b) => a - b);
  let streak = 0, run = 0;
  days.forEach((d, i) => { run = i && Math.round((d - days[i - 1]) / DAY) === 1 ? run + 1 : 1; streak = Math.max(streak, run); });
  const busiest = [...byDay].reduce<[number, P[]] | undefined>((a, b) => (!a || b[1].length > a[1].length ? b : a), undefined);
  const peak = week.indexOf(Math.max(...week));
  const nice = new Set(pool);
  const top = (of: (p: P) => (string | undefined)[]) => {
    const by = new Map<string, P[]>();
    for (const p of ps) for (const n of of(p)) if (n) (by.get(n) ?? by.set(n, []).get(n)!).push(p);
    return [...by].sort((a, b) => b[1].length - a[1].length).map(([name, g]): Named => {
      const fitting = g.filter((p) => nice.has(p)), from = fitting.length ? fitting : g;
      return { name, n: g.length, path: from[from.length >> 1].path };
    });
  };
  const places = top((p) => [o.place(p)]);
  const dayFit = busiest ? busiest[1].filter((p) => nice.has(p)) : [];
  return {
    year, photos: ps.length, videos: ps.filter((p) => p.video).length, days: days.length, streak,
    months, topMonth: months.indexOf(Math.max(...months)), hours, peakDay: (peak / 24) | 0, peakHour: peak % 24,
    day: busiest && { t: busiest[0], n: busiest[1].length, paths: spreadOf(dayFit.length ? dayFit : busiest[1], 4).map((p) => p.path) },
    places: places.slice(0, 5), placeN: places.length, people: top((p) => o.people(p)).slice(0, 5),
    cover: spreadOf(pool, 9).map((p) => p.path),
  };
}

/** "morning", "afternoon", "evening" or "night", for an hour of the day. */
export const partOfDay = (h: number) => (h >= 5 && h < 12 ? 'morning' : h >= 12 && h < 17 ? 'afternoon' : h >= 17 && h < 22 ? 'evening' : 'night');


/* ---------------- the cards ---------------- */
// A card is drawn for a moment in time: `t` seconds after it came on. Played one after another the cards are a story
// (the page's player and the video both call drawStory for every frame); a card saved as a picture is its last moment,
// with everything in place.
// The look is modelled on Spotify's Wrapped of 2026, studied from its own screens on 2026-12-10 (not from descriptions:
// a first version made from descriptions alone had its timings and none of its art, and the owner threw it out):
//  - a black ground with drawn art on it, bands of colour following the contours of soft shapes (recapart.ts), kept to
//    the top and bottom of the card so the middle is dark for the words;
//  - one colour for all the words of a part of the story, set in a wide, heavy face; white only for the row that won;
//  - few layouts, each plain: words alone in the middle, one huge number, a numbered list ruled with hairlines, a
//    photo edge to edge with words over its foot, a tilted card with a shiny edge.
// Motion, from one unofficial frame-by-frame study of the same edition: a thing fades in while rising 48 px, in 0.65 s,
// fast and then settling, 0.1 s after its neighbour; nothing bounces; a card pushes the last one off upwards in 0.38 s;
// the art never stops. Time is counted in the music's beats (100 a minute), so that a reveal lands on a beat and a
// card lasts a whole number of bars.
export type Format = 'story' | 'post';
export const BEAT = 0.6, BAR = 4 * BEAT, PUSH = 0.38;
const SIZE: Record<Format, [number, number]> = { story: [1080, 1920], post: [1080, 1350] };
/** What the page adds to the numbers: the year's biggest trip, what the photos show, how many trips, and how many photos the year before had. */
export interface Extras { trip?: { name: string; n: number; paths: string[] }; things: Named[]; trips: number; before?: number }
/** `say`: the card in a sentence, for a screen reader (a canvas is silent). `bars`: how long the card stays, in bars of the music. */
export interface Card { key: string; say: string; paths: string[]; bars: number; draw(k: Pen): void }
/** The canvas, its size, the photos a card needs (already loaded), the moment, and the colours of this part of the story (`key` for words, `rgb` the same as three numbers, `ramp` for the art). */
interface Pen { x: CanvasRenderingContext2D; W: number; H: number; tall: boolean; img: Map<string, ImageBitmap>; i: number; of: number; year: number; t: number; dur: number; key: string; rgb: string; ramp: string[]; film: boolean }

const INK = '#FFFFFF', GROUND = '#121110', PANEL = '#181513';
const FONT = 'Geist, "Helvetica Neue", Arial, sans-serif', WIDE = `"Archivo Variable", ${FONT}`; // the wide face: Archivo at its widest (OFL), for headlines, names and numbers
const P = 84; // side margin
const RISE = 48; // how far below its place a thing starts

const clamp = (u: number) => Math.min(1, Math.max(0, u));
const settle = (u: number) => 1 - (1 - clamp(u)) ** 4;
const inOut = (u: number) => ((u = clamp(u)) < 0.5 ? 4 * u ** 3 : 1 - (-2 * u + 2) ** 3 / 2);
/** How far a thing that comes on `at` seconds into the card has come: 0 (not yet) to 1 (in place). No `at`: it is there from the start. */
const come = (k: Pen, at?: number, over = 0.65) => (at === undefined ? 1 : settle((k.t - at) / over));
/** A number counting up to `v`, from `at`. */
const count = (k: Pen, v: number, at: number, over = 1.4) => Math.round(v * settle((k.t - at) / over));
/** The card's colour, let through by `a`. */
const tone = (k: Pen, a: number) => `rgba(${k.rgb},${a})`;

/** `wide`: the wide heavy face. `still`: it only fades in, without rising (the lines under a headline). */
interface Type { weight?: number; color?: string; max?: number; align?: CanvasTextAlign; track?: number; at?: number; wide?: boolean; still?: boolean }
function face(k: Pen, size: number, weight: number, track: number, wide?: boolean) {
  k.x.font = `${weight} ${size}px ${wide ? WIDE : FONT}`;
  Object.assign(k.x, { fontStretch: wide ? 'expanded' : 'normal', letterSpacing: `${track * size}px` });
}
function text(k: Pen, s: string, x: number, y: number, size: number, o: Type = {}) {
  const p = come(k, o.at, o.still ? 0.75 : 0.65);
  if (!p) return;
  const a = k.x.globalAlpha;
  face(k, size, o.weight ?? (o.wide ? 800 : 600), o.track ?? (o.wide ? -0.02 : -0.03), o.wide);
  k.x.globalAlpha = a * p;
  k.x.fillStyle = o.color ?? k.key;
  k.x.textAlign = o.align ?? 'left';
  k.x.fillText(s, x, y + (o.still ? 0 : (1 - p) * RISE), o.max);
  k.x.globalAlpha = a;
}
/** The size at which `s` is no wider than `max`: `size`, or smaller. */
function fit(k: Pen, s: string, size: number, max: number, o: Type = {}) {
  face(k, size, o.weight ?? (o.wide ? 800 : 600), o.track ?? (o.wide ? -0.02 : -0.03), o.wide);
  return size * Math.min(1, max / k.x.measureText(s).width);
}
/** A word in the middle of the card whose letters come one after another. */
function letters(k: Pen, s: string, cx: number, y: number, size: number, o: Type & { at: number }) {
  face(k, size, o.weight ?? 800, o.track ?? -0.02, o.wide);
  const xs = [...s].map((_, i) => k.x.measureText(s.slice(0, i)).width), w = k.x.measureText(s).width;
  [...s].forEach((c, i) => text(k, c, cx - w / 2 + xs[i], y, size, { ...o, at: o.at + i * 0.08 }));
}
const round = (k: Pen, x: number, y: number, w: number, h: number, r: number) => { k.x.beginPath(); k.x.roundRect(x, y, w, h, r); };
/** A photo filling a rounded box (cropped to cover it; around `box`, a face, when given). It is never quite still: it comes nearer through the card. */
function photo(k: Pen, path: string | undefined, x: number, y: number, w: number, h: number, o: { r?: number; box?: number[]; at?: number } = {}) {
  const p = come(k, o.at, 0.8);
  if (!p) return;
  const im = path ? k.img.get(path) : undefined, box = o.box;
  y += (1 - p) * RISE;
  k.x.save();
  k.x.globalAlpha *= p;
  round(k, x, y, w, h, o.r ?? 28);
  k.x.clip();
  k.x.fillStyle = 'rgba(255,255,255,.07)';
  k.x.fillRect(x, y, w, h);
  if (im) {
    const z = 1 + 0.08 * (1 - p) + 0.06 * (k.t / k.dur); // it arrives a little close and settles, then drifts nearer
    const s = Math.max(w / im.width, h / im.height) * z, sw = w / s, sh = h / s;
    // centre on the face when there is one, else on the middle
    const cx = box ? (box[0] + box[2] / 2) * im.width : im.width / 2, cy = box ? (box[1] + box[3] / 2) * im.height : im.height / 2;
    k.x.drawImage(im, Math.max(0, Math.min(im.width - sw, cx - sw / 2)), Math.max(0, Math.min(im.height - sh, cy - sh / 2)), sw, sh, x, y, w, h);
  }
  k.x.restore();
}
/** The art as it is now, for this card: `scene` says which shapes. */
const artNow = (k: Pen, scene: Scene) => art(k.W, k.H, k.i * 4.8 + k.t, scene, k.ramp);

/** Film grain: one small square of noise, laid over the card and moved twelve times a second. In a video it lies still: noise that changes over the whole frame is what a video file spends most of its size on (27 Mbit/s against 5). */
let noise: HTMLCanvasElement | undefined;
function grain(k: Pen) {
  if (!noise) {
    noise = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
    const nx = noise.getContext('2d')!, d = nx.createImageData(256, 256);
    let s = 20261210; // the same grain every time, so a video's frames can be made again exactly
    for (let i = 0; i < d.data.length; i += 4) { s = (Math.imul(s, 1664525) + 1013904223) | 0; const v = s >>> 24; d.data[i] = d.data[i + 1] = d.data[i + 2] = v > 127 ? 255 : 0; d.data[i + 3] = (s >>> 8) & 31; }
    nx.putImageData(d, 0, 0);
  }
  const f = k.film ? 0 : Math.floor(k.t * 12), ox = (f * 97) % 256, oy = (f * 57) % 256;
  k.x.save();
  k.x.translate(-ox, -oy);
  k.x.fillStyle = k.x.createPattern(noise, 'repeat')!;
  k.x.fillRect(ox, oy, k.W, k.H);
  k.x.restore();
}
// Lumen's mark (Dusk, design/logo/round2/dusk-mark.svg): seven blades of an aperture, in a square of 512 about its middle
const MARK: [string, string][] = [
  ['#BC8E74', 'M-223 -21.6L19.9 -64.4L-120.8 -188.6A224 224 0 0 0 -223 -21.6z'], ['#D97A4E', 'M-122.1 -187.8L62.8 -24.6L72.2 -212.1A224 224 0 0 0 -122.1 -187.8z'],
  ['#E8501F', 'M70.7 -212.6L58.4 33.8L210.8 -75.8A224 224 0 0 0 70.7 -212.6z'], ['#B8431C', 'M210.3 -77.3L10 66.7L190.7 117.5A224 224 0 0 0 210.3 -77.3z'],
  ['#8A3716', 'M191.5 116.2L-45.9 49.4L27 222.4A224 224 0 0 0 191.5 116.2z'], ['#B8431C', 'M28.5 222.2L-67.3 -5.1L-157 159.7A224 224 0 0 0 28.5 222.2z'],
  ['#E8501F', 'M-155.9 160.8L-38 -55.8L-222.8 -23.2A224 224 0 0 0 -155.9 160.8z'],
];
let blades: [string, Path2D][] | undefined;
/** Lumen's logo at the foot of a card, on a shade so it reads over whatever is there. Nothing else stands there (owner, 2026-12-10). */
function foot(k: Pen) {
  const { x, W, H } = k, shade = x.createLinearGradient(0, H - 190, 0, H), d = 46;
  shade.addColorStop(0, 'rgba(18,17,16,0)');
  shade.addColorStop(1, 'rgba(18,17,16,.78)');
  x.fillStyle = shade;
  x.fillRect(0, H - 190, W, 190);
  blades ??= MARK.map(([fill, path]) => [fill, new Path2D(path)]);
  x.save();
  x.translate(P + d / 2, H - 76);
  x.scale(d / 448, d / 448);
  for (const [fill, path] of blades) { x.fillStyle = fill; x.fill(path); }
  x.restore();
  text(k, 'Lumen', P + d + 14, H - 64, 34, { weight: 600, color: INK, track: -0.02 });
}
/** What most cards share: the black ground, the art on it, grain, the foot. */
function frame(k: Pen, scene: Scene) {
  const { x, W, H } = k, a = artNow(k, scene);
  x.fillStyle = GROUND;
  x.fillRect(0, 0, W, H);
  if (a) x.drawImage(a, 0, 0, W, H);
  grain(k);
  foot(k);
}
/**
 * A numbered list, ruled with hairlines, in the card's colour: the rows come from the last to the first, and the
 * first, when it lands, is white. A row may have a small photo and a second, smaller line.
 */
function list(k: Pen, title: string, rows: { name: string; sub?: string; path?: string }[], top: number, bottom: number, at: number) {
  const { x, W } = k, w = W - 2 * P, y0 = top + 64, rh = Math.min(k.tall ? 216 : 170, (bottom - y0) / rows.length);
  text(k, title, W / 2, top, 44, { align: 'center', wide: true, weight: 700, at: 0 });
  const rule = (y: number, a: number) => { x.fillStyle = tone(k, 0.4 * a); x.fillRect(P, y, w * a, 2); };
  rows.forEach((r, i) => {
    const y = y0 + i * rh, a = at + (rows.length - 1 - i) * 0.26, c = come(k, a), won = i === 0 && come(k, a + 0.3) > 0.5, col = won ? INK : k.key;
    if (!c) return;
    rule(y, c);
    text(k, String(i + 1), P + 4, y + rh * 0.58, 34, { weight: 500, color: col, track: 0, at: a });
    let nx = P + 64;
    if (r.path !== undefined) { const th = rh * 0.72; photo(k, r.path, nx, y + rh * 0.14, th, th, { r: 16, at: a }); nx += th + 34; }
    const max = W - P - nx, size = Math.max(34, fit(k, r.name, r.path !== undefined ? 56 : 76, max, { wide: true }));
    text(k, r.name, nx, y + rh * (r.sub ? 0.5 : 0.62), size, { wide: true, color: col, max, at: a });
    if (r.sub) text(k, r.sub, nx + 2, y + rh * 0.76, 30, { weight: 500, color: won ? 'rgba(255,255,255,.75)' : tone(k, 0.75), track: 0, at: a + 0.1, still: true });
  });
  rule(y0 + rows.length * rh, come(k, at));
}
/**
 * A card lying on the card: tilted, with a shiny edge (the art at its brightest) round a dark panel. `inside` draws
 * what is on it, in the panel's own box.
 */
function foil(k: Pen, cx: number, cy: number, w: number, h: number, tilt: number, at: number | undefined, inside: (x: number, y: number, w: number, h: number) => void) {
  const c = come(k, at, 0.9);
  if (!c) return;
  const { x } = k, edge = 14, shine = art(k.W, k.H, k.i * 4.8 + k.t, 'foil', k.ramp);
  x.save();
  x.translate(cx, cy + (1 - c) * RISE * 2);
  x.rotate(tilt * (1.6 - 0.6 * c));
  x.scale(0.92 + 0.08 * c, 0.92 + 0.08 * c);
  x.globalAlpha *= c;
  x.shadowColor = 'rgba(0,0,0,.55)';
  x.shadowBlur = 60;
  x.shadowOffsetY = 24;
  round(k, -w / 2, -h / 2, w, h, 40);
  x.fillStyle = k.key;
  x.fill();
  x.shadowColor = 'transparent';
  if (shine) { x.save(); x.clip(); x.drawImage(shine, -w / 2, -h / 2, w, h); x.restore(); }
  round(k, -w / 2 + edge, -h / 2 + edge, w - 2 * edge, h - 2 * edge, 28);
  x.fillStyle = PANEL;
  x.fill();
  inside(-w / 2 + edge, -h / 2 + edge, w - 2 * edge, h - 2 * edge);
  x.restore();
}

/** The cards for a year, in order. A card whose numbers are missing (no places, no trip, no people) is left out. */
export function cards(r: Recap, e: Extras): Card[] {
  const out: Card[] = [], B = BEAT;
  const n = (v: number, one: string) => `${fmt(v)} ${one}${v === 1 ? '' : 's'}`;
  const stills = r.photos - r.videos;

  // three photos of the year lying on one another, and the year under them
  out.push({ key: 'cover', say: `${r.year} in photos`, bars: 2, paths: r.cover, draw(k) {
    frame(k, 'gate');
    const { W, H } = k, s = k.tall ? 1 : 0.7, w = 500 * s, h = 660 * s, cy = H * (k.tall ? 0.45 : 0.5), c = r.cover, pick = [c[0], c[c.length - 1], c[c.length >> 1]];
    text(k, 'Your year in photos', W / 2, H * (k.tall ? 0.2 : 0.17), 44, { align: 'center', wide: true, weight: 700, at: 0.1 });
    [[-215 * s, 36, -0.11], [215 * s, 14, 0.09], [0, -12, -0.02]].forEach(([dx, dy, tilt], i) =>
      foil(k, W / 2 + dx, cy + dy, w, h, tilt, B + i * 0.22, (x, y, pw, ph) => photo(k, pick[i], x + 8, y + 8, pw - 16, ph - 16, { r: 20 })));
    letters(k, String(r.year), W / 2, H * (k.tall ? 0.82 : 0.86), fit(k, String(r.year), 300 * s, W - 2 * P, { wide: true }), { at: 2.5 * B, wide: true });
  } });

  // the number alone, counting up; what it amounts to after it
  out.push({ key: 'count', say: `${[stills && n(stills, 'photo'), r.videos && n(r.videos, 'video')].filter(Boolean).join(' and ')}, on ${n(r.days, 'day')} of the year`, bars: 3, paths: [], draw(k) {
    frame(k, 'gate');
    const { W, H } = k, shots = stills || r.photos, big = fit(k, fmt(shots), k.tall ? 400 : 300, W - 2 * P, { wide: true });
    text(k, 'You took', W / 2, H * 0.33, 50, { align: 'center', wide: true, weight: 700, at: 0 });
    text(k, fmt(count(k, shots, B, 2.4)), W / 2, H * 0.33 + 60 + big * 0.76, big, { align: 'center', wide: true, at: B });
    const y = H * 0.33 + 60 + big * 0.76 + (k.tall ? 110 : 90);
    text(k, `${stills ? (stills === 1 ? 'photo' : 'photos') : 'videos'}${stills && r.videos ? ` and ${n(r.videos, 'video')}` : ''}`, W / 2, y, 62, { align: 'center', wide: true, weight: 700, at: B + 0.1 });
    const rolls = Math.round(stills / 36), diff = e.before ? r.photos - e.before : 0;
    const facts = [`on ${n(r.days, 'day')} of the year`, rolls > 1 && `about ${n(rolls, 'roll')} of film`, diff && `${fmt(Math.abs(diff))} ${diff > 0 ? 'more' : 'fewer'} than in ${r.year - 1}`].filter(Boolean) as string[];
    facts.forEach((f, i) => text(k, f, W / 2, y + 96 + i * 58, 38, { align: 'center', weight: 500, color: tone(k, 0.8), track: -0.01, at: (5 + i) * B, still: true }));
  } });

  out.push({ key: 'months', say: `${MONTHS[r.topMonth]} was your month: ${n(r.months[r.topMonth], 'photo')}`, bars: 2, paths: [], draw(k) {
    frame(k, 'flow');
    const top = r.months.map((v, m) => ({ v, m })).filter((a) => a.v).sort((a, b) => b.v - a.v).slice(0, 5);
    list(k, 'Your busiest months', top.map((a) => ({ name: MONTHS[a.m], sub: n(a.v, 'photo') })), k.H * 0.2, k.H * 0.86, B);
  } });

  // one photo of the day, edge to edge, the date over its foot
  if (r.day && r.day.n > 1) out.push({ key: 'day', say: `Your biggest day: ${n(r.day.n, 'photo')}`, bars: 2, paths: r.day.paths.slice(0, 1), draw(k) {
    const { x, W, H } = k, d = new Date(r.day!.t), date = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
    x.fillStyle = GROUND;
    x.fillRect(0, 0, W, H);
    photo(k, r.day!.paths[0], 0, 0, W, H, { r: 0 });
    const shade = x.createLinearGradient(0, H * 0.42, 0, H);
    shade.addColorStop(0, 'rgba(18,17,16,0)');
    shade.addColorStop(0.62, 'rgba(18,17,16,.82)');
    shade.addColorStop(1, 'rgba(18,17,16,.94)');
    x.fillStyle = shade;
    x.fillRect(0, H * 0.42, W, H * 0.58);
    grain(k);
    text(k, 'Your biggest day', W / 2, H * 0.72, 44, { align: 'center', wide: true, weight: 700, at: B });
    text(k, date, W / 2, H * 0.72 + (k.tall ? 150 : 120), fit(k, date, k.tall ? 150 : 120, W - 2 * P, { wide: true }), { align: 'center', wide: true, at: B + 0.15 });
    text(k, `${n(r.day!.n, 'photo')} in one day`, W / 2, H * 0.72 + (k.tall ? 222 : 180), 38, { align: 'center', weight: 500, color: INK, track: -0.01, at: 3 * B, still: true });
    foot(k);
  } });

  if (r.places.length) out.push({ key: 'places', say: `Where you took photos: ${r.places.slice(0, 4).map((p) => p.name).join(', ')}`, bars: 3, paths: r.places.slice(0, 5).map((p) => p.path), draw(k) {
    frame(k, 'kite');
    list(k, r.placeN > 1 ? 'Your top places' : 'Where you took photos', r.places.slice(0, k.tall ? 5 : 4).map((p) => ({ name: p.name, sub: n(p.n, 'photo'), path: p.path })), k.H * 0.2, k.H * 0.86, B);
  } });

  // the trip as a card to keep: its photo, its name, its dates
  if (e.trip) out.push({ key: 'trip', say: `Your biggest trip: ${e.trip.name}`, bars: 2, paths: e.trip.paths.slice(0, 1), draw(k) {
    frame(k, 'tile');
    const { W, H } = k, t = e.trip!, [name, when] = t.name.split(' · '), s = k.tall ? 1 : 0.74;
    text(k, e.trips > 1 ? `The biggest of ${e.trips} trips` : 'Your trip', W / 2, H * 0.13, 44, { align: 'center', wide: true, weight: 700, at: 0 });
    foil(k, W / 2, H * 0.52, 760 * s, 1080 * s, -0.035, B, (x, y, w, h) => {
      photo(k, t.paths[0], x + 14, y + 14, w - 28, h * 0.68, { r: 18 });
      text(k, name, x + 34, y + h * 0.68 + 108 * s, fit(k, name, 84 * s, w - 68, { wide: true }), { wide: true, color: INK });
      text(k, [when, n(t.n, 'photo')].filter(Boolean).join('  ·  '), x + 36, y + h * 0.68 + 172 * s, 32 * s, { weight: 500, track: -0.01 });
      text(k, `${k.year}  ·  Lumen`, x + 36, y + h - 40 * s, 24 * s, { weight: 500, color: tone(k, 0.6), track: 0.02 });
    });
  } });

  if (e.things.length > 1) out.push({ key: 'things', say: `What you photographed: ${e.things.slice(0, 4).map((t) => t.name).join(', ')}`, bars: 2, paths: e.things.slice(0, 5).map((t) => t.path), draw(k) {
    frame(k, 'flow');
    list(k, 'What you photographed', e.things.slice(0, k.tall ? 5 : 4).map((t) => ({ name: t.name, sub: n(t.n, 'photo'), path: t.path })), k.H * 0.2, k.H * 0.86, B);
  } });

  // people as cards: the one most photographed in front
  if (r.people.length) out.push({ key: 'people', say: `The people in your year: ${r.people.slice(0, 3).map((p) => p.name).join(', ')}`, bars: 2, paths: r.people.slice(0, 3).map((p) => p.path), draw(k) {
    frame(k, 'gate');
    const { W, H } = k, ps = r.people.slice(0, 3), s = k.tall ? 1 : 0.72;
    text(k, ps.length > 1 ? 'The people in your year' : 'Your year with', W / 2, H * 0.13, 44, { align: 'center', wide: true, weight: 700, at: 0 });
    const person = (p: Named, w: number, h: number) => (x: number, y: number, pw: number) => {
      const d = w * 0.62;
      photo(k, p.path, x + (pw - d) / 2, y + h * 0.08, d, d, { r: d / 2, box: p.box });
      text(k, p.name, x + pw / 2, y + h * 0.08 + d + h * 0.14, fit(k, p.name, w * 0.12, pw - 48, { wide: true }), { align: 'center', wide: true, color: INK });
      text(k, n(p.n, 'photo'), x + pw / 2, y + h * 0.08 + d + h * 0.22, w * 0.05, { align: 'center', weight: 500, track: -0.01 });
    };
    ps.slice(1).forEach((p, i) => foil(k, W / 2 + (i ? 250 : -250) * s, H * 0.56 + 150 * s, 400 * s, 540 * s, i ? 0.1 : -0.1, 2 * B + i * 0.2, person(p, 400 * s, 540 * s)));
    foil(k, W / 2, H * (ps.length > 1 ? 0.45 : 0.5), 600 * s, 800 * s, -0.02, B, person(ps[0], 600 * s, 800 * s));
  } });

  out.push({ key: 'rhythm', say: `${WEEKDAYS[r.peakDay]} ${partOfDay(r.peakHour)}s are yours`, bars: 2, paths: [], draw(k) {
    frame(k, 'tile');
    const { x, W, H } = k, a = WEEKDAYS[r.peakDay], b = `${partOfDay(r.peakHour)}s`, size = Math.min(fit(k, a, 170, W - 2 * P, { wide: true }), fit(k, b, 170, W - 2 * P, { wide: true })), y = H * 0.36;
    text(k, 'When you take photos', W / 2, H * 0.2, 44, { align: 'center', wide: true, weight: 700, at: 0 });
    text(k, a, W / 2, y, size, { align: 'center', wide: true, at: B });
    text(k, b, W / 2, y + size * 1.02, size, { align: 'center', wide: true, at: B + 0.1 });
    text(k, `Most of them around ${String(r.peakHour).padStart(2, '0')}:00${r.streak > 2 ? `  ·  ${r.streak} days in a row at best` : ''}`, W / 2, y + size * 1.02 + 86, 36, { align: 'center', weight: 500, color: tone(k, 0.8), track: -0.01, at: 3 * B, still: true });
    // the day's 24 hours as bars, the busiest one white
    const top = y + size * 1.02 + 170, h = H * 0.84 - top, max = Math.max(1, ...r.hours), gap = 8, bw = (W - 2 * P - gap * 23) / 24, peak = r.hours.indexOf(max);
    r.hours.forEach((v, i) => {
      const c = come(k, 2 * B + i * 0.025, 0.7), bh = Math.max(6, (v / max) * (h - 50)) * c;
      if (!c) return;
      round(k, P + i * (bw + gap), top + h - 50 - bh, bw, bh, Math.min(12, bw / 2));
      x.fillStyle = i === peak && come(k, 4 * B) > 0.5 ? INK : tone(k, 0.55);
      x.fill();
      if (i % 6 === 0) text(k, String(i).padStart(2, '0'), P + i * (bw + gap) + bw / 2, top + h - 8, 26, { align: 'center', weight: 500, color: tone(k, 0.7), track: 0 });
    });
  } });

  // the one most worth sharing: the whole year on one card (a picture, two short lists, two numbers)
  out.push({ key: 'end', say: `That was ${r.year}`, bars: 3, paths: r.cover.slice(0, 1), draw(k) {
    frame(k, 'halo');
    const { W, H } = k, d = k.tall ? 600 : 400, py = H * (k.tall ? 0.09 : 0.07);
    foil(k, W / 2, py + d / 2, d, d, 0, 0.1, (x, y, w, h) => photo(k, r.cover[0], x + 6, y + 6, w - 12, h - 12, { r: 22 }));
    const cols: [string, string[]][] = [];
    if (r.places.length) cols.push(['Top places', r.places.map((p) => p.name)]);
    if (e.things.length > 1) cols.push(['Most photographed', e.things.map((t) => t.name)]);
    if (cols.length < 2) cols.push(['Busiest months', r.months.map((v, m) => ({ v, m })).filter((a) => a.v).sort((a, b) => b.v - a.v).map((a) => MONTHS[a.m])]);
    const y = py + d + (k.tall ? 130 : 84), shade = k.x.createLinearGradient(0, y - 150, 0, y - 30);
    // the words stand on shade, not on the rings
    shade.addColorStop(0, 'rgba(18,17,16,0)');
    shade.addColorStop(1, 'rgba(18,17,16,.9)');
    k.x.fillStyle = shade;
    k.x.fillRect(0, y - 150, W, H - y + 150);
    const lead = k.tall ? 62 : 48, rows = k.tall ? 5 : 3, cw = (W - 2 * P - 40) / 2;
    cols.slice(0, 2).forEach(([title, names], c) => {
      const cx = P + c * (cw + 40);
      text(k, title, cx, y, 30, { weight: 500, track: -0.01, at: B + c * 0.1 });
      names.slice(0, rows).forEach((s, i) => {
        text(k, String(i + 1), cx, y + 66 + i * lead, 40, { weight: 600, color: INK, at: B + 0.15 + c * 0.1 + i * 0.08 });
        text(k, s, cx + 48, y + 66 + i * lead, 40, { weight: 700, color: INK, max: cw - 48, at: B + 0.15 + c * 0.1 + i * 0.08 });
      });
    });
    const fy = y + 66 + rows * lead + (k.tall ? 70 : 34);
    ([['Photos', r.photos], ['Days with photos', r.days]] as const).forEach(([title, v], c) => {
      const cx = P + c * (cw + 40);
      text(k, title, cx, fy, 30, { weight: 500, track: -0.01, at: 3 * B + c * 0.2 });
      text(k, fmt(count(k, v, 3 * B + c * 0.2)), cx - 4, fy + (k.tall ? 104 : 80), k.tall ? 96 : 72, { wide: true, color: INK, at: 3 * B + c * 0.2 });
    });
    foot(k); // again, over the shade
  } });
  return out;
}

/** How long the story is, in seconds, and which card (and how far into it) is on at second `T`. */
export const storyLength = (all: Card[]) => all.reduce((s, c) => s + c.bars, 0) * BAR;
export function storyAt(all: Card[], T: number) {
  let i = 0;
  while (i < all.length - 1 && T >= all[i].bars * BAR) T -= all[i++].bars * BAR;
  return { i, t: T };
}

/**
 * Draws card `i` of `all` as it is `t` seconds after it came on (no `t`: its last moment, the card as a picture) on a
 * canvas of the format's size. `img` holds the photos its `paths` name. While `t` is under PUSH and `from` names
 * another card, that one is still leaving: upwards when `dir` is 1 (the story going on), downwards when going back.
 * `film`: the frame is one of a video's.
 */
export function drawStory(cv: HTMLCanvasElement | OffscreenCanvas, all: Card[], year: number, format: Format, img: Map<string, ImageBitmap>, i: number, t = Infinity, from = -1, dir = 1, film = false) {
  const [W, H] = SIZE[format];
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const x = cv.getContext('2d') as CanvasRenderingContext2D;
  x.textBaseline = 'alphabetic';
  x.imageSmoothingQuality = 'high';
  const one = (j: number, at: number, dy: number) => {
    const dur = all[j].bars * BAR, part = PARTS[Math.min(2, ((3 * j) / all.length) | 0)]; // the story has three parts, each with its colours
    x.save();
    x.translate(0, dy);
    x.beginPath();
    x.rect(0, 0, W, H);
    x.clip();
    all[j].draw({ x, W, H, tall: format === 'story', img, i: j, of: all.length, year, dur, t: Math.max(0, Math.min(at, dur)), key: part.ink, rgb: [1, 3, 5].map((c) => parseInt(part.ink.slice(c, c + 2), 16)).join(','), ramp: part.ramp, film });
    x.restore();
  };
  const p = from >= 0 && from !== i && t < PUSH ? inOut(t / PUSH) : 1;
  if (p < 1) one(from, Infinity, -dir * H * p);
  one(i, t, dir * H * (1 - p));
}
/** Card `i` as a picture. */
export const drawCard = (cv: HTMLCanvasElement, all: Card[], i: number, year: number, format: Format, img: Map<string, ImageBitmap>) => drawStory(cv, all, year, format, img, i);
