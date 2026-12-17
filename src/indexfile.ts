// Portable index: a folder's index saved as one file inside that folder, so the folder (or drive)
// can be opened on another computer without indexing again. Paths inside the file are relative to the folder.
// Layout: "LUMN" | version u32 | json length u32 | JSON metadata | Float32 embeddings | WebP thumbnails.
// Version 2 adds video frames: after each item's embedding come its frame embeddings (count in the metadata). A video's
// metadata may also hold the text read from each frame (`texts`); older readers ignore it.
// The metadata may also list albums (`albums`, with paths relative to the folder), so they survive the browser's data
// being cleared; readers that do not know the field ignore it, so it needs no new version.
import type { Album, Photo } from './types';

export const INDEX_NAME = '.lumen-index';           // dot-file: hidden, and skipped by the folder walk
/** The search model. Indexes made by another model are re-embedded from their thumbnails. */
export const MODEL_ID = 'Xenova/siglip-base-patch16-256';
/** The model before SigLIP. Its embeddings live on as `clip`, for search in other languages. */
export const CLIP_ID = 'Xenova/clip-vit-base-patch32';
const VERSION = 2;

type Meta = Omit<Photo, 'thumb' | 'emb' | 'video' | 'faces' | 'fv'> & { t: [number, number]; v?: { duration: number; times: number[]; texts?: string[] } };

export function encodeIndex(ps: Photo[], albums: Album[] = []): Blob {
  const dims = ps[0]?.emb.length ?? 512;
  let off = 0;
  // faces stay out, like the other models' embeddings: a folder opened elsewhere is scanned for them again there
  const photos: Meta[] = ps.map(({ thumb, emb: _emb, clip: _clip, sharp: _sharp, faces: _faces, fv: _fv, video, ...rest }) => {
    const m: Meta = { ...rest, t: [off, thumb.size] };
    if (video) m.v = { duration: video.duration, times: video.times, ...(video.texts && { texts: video.texts }) };
    off += thumb.size;
    return m;
  });
  const json = new TextEncoder().encode(JSON.stringify({ model: MODEL_ID, dims, photos, albums }));
  const head = new DataView(new ArrayBuffer(12));
  [...'LUMN'].forEach((c, i) => head.setUint8(i, c.charCodeAt(0)));
  head.setUint32(4, VERSION, true);
  head.setUint32(8, json.length, true);
  const rows = ps.reduce((n, p) => n + 1 + (p.video?.frames.length ?? 0), 0);
  const embs = new Float32Array(rows * dims);
  let r = 0;
  for (const p of ps) for (const e of [p.emb, ...(p.video?.frames ?? [])]) embs.set(e, r++ * dims);
  return new Blob([head.buffer, json, embs.buffer, ...ps.map((p) => p.thumb)]);
}

/** The photos and albums stored in an index file, or undefined if it is not an index. An index made with CLIP has 512-number embeddings. */
export async function decodeIndex(b: Blob): Promise<{ photos: Photo[]; albums: Album[] } | undefined> {
  if (b.size < 12) return;
  const head = new DataView(await b.slice(0, 12).arrayBuffer());
  const magic = String.fromCharCode(...[0, 1, 2, 3].map((i) => head.getUint8(i)));
  const version = head.getUint32(4, true);
  if (magic !== 'LUMN' || version < 1 || version > VERSION) return;
  const jl = head.getUint32(8, true);
  const meta = JSON.parse(await b.slice(12, 12 + jl).text()) as { model: string; dims: number; photos: Meta[]; albums?: Album[] };
  if (meta.model !== MODEL_ID && meta.model !== CLIP_ID) return;
  const dims = meta.dims, rows = meta.photos.reduce((n, m) => n + 1 + (m.v?.times.length ?? 0), 0);
  const e0 = 12 + jl, t0 = e0 + rows * dims * 4;
  const embs = new Float32Array(await b.slice(e0, t0).arrayBuffer());
  let r = 0;
  const row = () => embs.slice(r * dims, ++r * dims);
  const photos = meta.photos.map(({ t, v, ...rest }) => {
    const p: Photo = { ...rest, emb: row(), thumb: b.slice(t0 + t[0], t0 + t[0] + t[1], 'image/webp') };
    if (v) p.video = { duration: v.duration, times: v.times, frames: v.times.map(row), ...(v.texts && { texts: v.texts }) };
    return p;
  });
  return { photos, albums: meta.albums ?? [] };
}
