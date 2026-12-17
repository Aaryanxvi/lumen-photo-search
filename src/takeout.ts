// Google Takeout: an exported Google Photos library keeps each photo's date, place and the people Google was told
// about in a small .json file beside the photo. Lumen reads those files so an export is searchable as it was in Google.
import type { Sidecar } from './types';

const cut = (s: string) => s.slice(0, 46); // Takeout cuts these names to 46 characters before ".json"

/**
 * The Takeout file that describes the photo `name`, among the .json files of the same folder:
 * "IMG_1.jpg.supplemental-metadata.json" (exports since late 2024) or "IMG_1.jpg.json" (before).
 * A numbered copy "IMG_1(1).jpg" pairs with "IMG_1.jpg(1).json", an edited copy "IMG_1-edited.jpg" with the
 * original's file, and a file with none of its own (a Live Photo's video "IMG_1.MP4") with its still's.
 */
export function sidecarFor(name: string, jsons: { has(name: string): boolean }, twin = true): string | undefined {
  const dot = name.lastIndexOf('.');
  if (dot < 1) return;
  // ponytail: "-edited" is what English exports write; other languages' suffixes are not matched (the file date is used)
  const stem = name.slice(0, dot).replace(/-edited$/, ''), ext = name.slice(dot);
  const n = stem.match(/\(\d+\)$/)?.[0] ?? '', base = stem.slice(0, stem.length - n.length) + ext;
  for (const c of [`${cut(`${name}.supplemental-metadata`)}.json`, `${cut(name)}.json`, `${cut(`${base}.supplemental-metadata`)}${n}.json`, `${cut(base)}${n}.json`])
    if (jsons.has(c)) return c;
  if (twin) for (const e of ['.HEIC', '.heic', '.JPG', '.jpg', '.JPEG', '.jpeg']) {
    const c = e === ext ? undefined : sidecarFor(stem + e, jsons, false);
    if (c) return c;
  }
}

/** What a Takeout file says about its photo. Google writes 0, 0 for "no location". Any other .json reads as nothing. */
export function readSidecar(json: string): Sidecar {
  try {
    const j = JSON.parse(json), t = +j.photoTakenTime?.timestamp * 1000;
    const g = [j.geoData, j.geoDataExif].find((x) => typeof x?.latitude === 'number' && typeof x?.longitude === 'number' && (x.latitude || x.longitude));
    return {
      taken: t > 0 ? t : undefined, lat: g?.latitude, lon: g?.longitude,
      people: Array.isArray(j.people) ? j.people.map((p: { name?: unknown }) => String(p?.name ?? '').trim()).filter(Boolean) : [],
    };
  } catch { return { people: [] }; }
}

/**
 * Adds what a Takeout file knows to a photo: its people, and the date and place when the photo has none of its own
 * (`taken` equal to the file's date means the photo carried no date).
 */
export const withSidecar = <T extends { taken: number; mtime: number; lat?: number; lon?: number }>(p: T, s?: Sidecar): T & { people?: string[] } =>
  !s ? p : {
    ...p, people: s.people,
    taken: p.taken === p.mtime && s.taken ? s.taken : p.taken,
    ...(p.lat == null && s.lat != null ? { lat: s.lat, lon: s.lon } : {}),
  };

/** Whether a photo shows the person `who` (lowercase): the whole name as Google has it, or its first words ("alice" for "Alice Smith"). */
export const hasPerson = (people: string[] | undefined, who: string) =>
  !!people?.some((n) => { const l = n.toLowerCase(); return l === who || l.startsWith(`${who} `); });
