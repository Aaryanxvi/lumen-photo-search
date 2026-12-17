// Media helpers that need the page (not the worker): video frames, photos the browser can't show (HEIC, TIFF,
// camera RAW) converted to JPEG, and removing location before sharing.
import piexif from 'piexifjs';
import { isHeic, isRaw, isTiff, isVideo, needsConvert } from './folder';

/** Any photo Lumen converts (see `needsConvert`) → JPEG the browser can show. */
export async function toJpeg(f: File): Promise<Blob> {
  if (isRaw(f.name)) return rawPreview(f);
  if (isTiff(f.name)) return tiffToJpeg(f);
  return heicToJpeg(f);
}

/**
 * Where the JPEG that starts at `i` ends, or -1 if it isn't one a browser can show (lossless JPEG, as used for
 * a RAW file's sensor data, is refused). Walks the markers and skips each scan's data.
 */
export function jpegEnd(u: Uint8Array, i: number): number {
  let p = i + 2;
  while (p + 1 < u.length) {
    if (u[p] !== 0xff) return -1;
    const m = u[p + 1];
    if (m === 0xff) { p++; continue; }                     // fill byte
    if (m === 0xd9) return p + 2;                          // end of image
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { p += 2; continue; }
    if (m === 0xc3 || (m >= 0xc5 && m <= 0xc7) || m === 0xcb || (m >= 0xcd && m <= 0xcf)) return -1;
    if (p + 3 >= u.length) return -1;
    p += 2 + ((u[p + 2] << 8) | u[p + 3]);
    if (m === 0xda) while (p + 1 < u.length && !(u[p] === 0xff && u[p + 1] !== 0 && (u[p + 1] < 0xd0 || u[p + 1] > 0xd7))) p++;
  }
  return -1;
}

/** Every JPEG embedded in a file, largest first. */
export function embeddedJpegs(u: Uint8Array): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 2 < u.length; i++) {
    if (u[i] !== 0xff || u[i + 1] !== 0xd8 || u[i + 2] !== 0xff) continue;
    const end = jpegEnd(u, i);
    if (end > 0) { out.push([i, end]); i = end - 1; }      // skip what's inside it (its own small thumbnail)
  }
  return out.sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
}

/**
 * Camera RAW → the full-size JPEG preview the camera stores inside it (every common RAW format has one).
 * ponytail: shows the camera's preview, not a fresh development of the sensor data; a RAW developer (e.g. LibRaw
 * compiled to wasm) is the upgrade if previews ever fall short.
 */
async function rawPreview(f: Blob) {
  const u = new Uint8Array(await f.arrayBuffer());
  for (const [a, b] of embeddedJpegs(u)) {
    const j = new Blob([u.slice(a, b)], { type: 'image/jpeg' });
    try { (await createImageBitmap(j)).close(); return j; } catch { /* not decodable: try the next one */ }
  }
  throw new Error('no preview inside this RAW file');
}

/** TIFF → JPEG. The decoder (~60 KB) loads only when a TIFF appears. ponytail: decodes on the page; move to a worker if big scans stall it. */
async function tiffToJpeg(f: Blob) {
  const UTIF = (await import('utif')).default;
  const buf = await f.arrayBuffer();
  const pages = UTIF.decode(buf);
  const area = (x: (typeof pages)[number]) => (x.t256?.[0] ?? 0) * (x.t257?.[0] ?? 0);
  const page = pages.reduce((a, b) => (area(b) > area(a) ? b : a));  // the largest page
  if (page.t259?.[0] === 32946) page.t259 = [8];          // old code for Deflate; the decoder knows only the new one
  UTIF.decodeImage(buf, page, pages);
  const rgba = UTIF.toRGBA8(page);
  const c = Object.assign(document.createElement('canvas'), { width: page.width, height: page.height });
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), page.width, page.height), 0, 0);
  return new Promise<Blob>((r, x) => c.toBlob((b) => (b ? r(b) : x(new Error('TIFF could not be converted'))), 'image/jpeg', 0.9));
}

/** iPhone HEIC photo → JPEG the browser can show. The decoder (~3 MB) loads only when a HEIC photo appears. */
export async function heicToJpeg(b: Blob) {
  const { heicTo } = await import('heic-to');
  return heicTo({ blob: b, type: 'image/jpeg', quality: 0.9 });
}

const once = (el: HTMLMediaElement, ev: string, ms = 8000) =>
  new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error(`${ev} timed out`)), ms);
    el.addEventListener(ev, () => { clearTimeout(t); res(); }, { once: true });
    el.addEventListener('error', () => { clearTimeout(t); rej(new Error('this video format cannot be played')); }, { once: true });
  });

/** How far apart a video's stills are at most (seconds), and how many it gets at most. */
export const FRAME_EVERY = 4, MAX_FRAMES = 60;
/**
 * When to take a video's stills: one every 4 s, each in the middle of its stretch; past 4 minutes the 60 stills
 * spread out (a 10-minute clip: every 10 s). Until 2026-12-11 the cap was 12 (every 50 s in a 10-minute clip).
 */
export const frameTimes = (duration: number) => {
  const n = Math.max(1, Math.min(MAX_FRAMES, Math.ceil(duration / FRAME_EVERY)));
  return Array.from({ length: n }, (_, i) => +(((i + 0.5) * duration) / n).toFixed(2));
};
/** The size stills are taken at for reading text and finding faces (long side, pixels): a 1080p frame as it is. */
export const BIG_FRAME = 1920;

/**
 * Stills of a video, each at most `max` px on its long side: at `frameTimes` (for indexing, ~512 px), or at the
 * times given (to read text in them or find faces, at BIG_FRAME).
 * Searching a video means searching these stills; the best one tells the viewer where to start playing.
 */
export async function videoFrames(file: File, at?: number[], max = 512) {
  const url = URL.createObjectURL(file);
  const v = Object.assign(document.createElement('video'), { muted: true, preload: 'auto', playsInline: true, src: url });
  try {
    await once(v, 'loadedmetadata');
    if (!Number.isFinite(v.duration)) { v.currentTime = 1e9; await once(v, 'seeked'); } // some recordings report no length until sought
    const duration = Number.isFinite(v.duration) ? v.duration : 0;
    const times = at ?? frameTimes(duration);
    const s = Math.min(1, max / Math.max(v.videoWidth, v.videoHeight));
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(v.videoWidth * s), height: Math.round(v.videoHeight * s) });
    const x = c.getContext('2d')!;
    const blobs: Blob[] = [];
    for (const t of times) {
      v.currentTime = t;
      await once(v, 'seeked');
      x.drawImage(v, 0, 0, c.width, c.height);
      blobs.push(await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.85)));
    }
    return { blobs, times, duration, w: v.videoWidth, h: v.videoHeight };
  } finally {
    v.removeAttribute('src');
    v.load();
    URL.revokeObjectURL(url);
  }
}

/** A copy of the photo without its location, for sharing. JPEGs keep everything else; other formats are re-encoded. */
export async function withoutLocation(f: File): Promise<File> {
  if (isVideo(f.name)) return f; // ponytail: location inside video files is kept; removing it needs remuxing
  if (/\.jpe?g$/i.test(f.name) || f.type === 'image/jpeg') {
    const bin = await binary(f);
    try {
      const ex = piexif.load(bin);
      if (!ex.GPS || !Object.keys(ex.GPS).length) return f;
      ex.GPS = {};
      return new File([bytes(piexif.insert(piexif.dump(ex), bin))], f.name, { type: 'image/jpeg', lastModified: f.lastModified });
    } catch {
      return reencode(f, 'image/jpeg');
    }
  }
  if (/\.(png|gif)$/i.test(f.name)) return f; // these rarely carry location, and re-encoding a GIF would stop it animating
  if (needsConvert(f.name)) return new File([await toJpeg(f)], f.name.replace(/\.[^.]+$/, '.jpg'), { type: 'image/jpeg' });
  return reencode(f, f.type === 'image/webp' ? 'image/webp' : 'image/jpeg');
}

async function reencode(f: File, type: string) {
  const bmp = await createImageBitmap(f);
  const c = Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  bmp.close();
  const b = await new Promise<Blob>((r) => c.toBlob((x) => r(x!), type, 0.95));
  return new File([b], f.name, { type, lastModified: f.lastModified });
}

const binary = async (f: Blob) => {
  const u = new Uint8Array(await f.arrayBuffer());
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return s;
};
const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
