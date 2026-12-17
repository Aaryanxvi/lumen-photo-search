// Offline place names: GeoNames towns of 5,000+ people (CC BY 4.0), bundled with the app and looked up on the device.
// The list has cities and towns, not the districts inside them (scripts/build-cities.mjs), so a place is named "San Francisco", not "Noe Valley".
import { km } from './insights';

export type City = [name: string, country: string, lat: number, lon: number];
export interface Gazetteer {
  /** The closest town within `maxKm`, with its distance. */
  nearest(lat: number, lon: number, maxKm?: number): { city: City; km: number } | undefined;
  /** Towns whose name matches what was typed ("lisb", "paris, france"): exact names first, then names and words that start with it. */
  search(q: string, n?: number): City[];
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

const cell = (lat: number, lon: number) => `${Math.floor(lat)},${Math.floor(lon)}`;

export function gazetteer(cities: City[]): Gazetteer {
  const grid = new Map<string, City[]>();
  let keys: string[] | undefined;
  for (const c of cities) {
    const k = cell(c[2], c[3]);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(c);
  }
  return {
    nearest(lat, lon, maxKm = 40) {
      // search enough 1° cells around the point to cover maxKm (a degree of longitude shrinks towards the poles)
      const rLat = Math.min(3, Math.ceil(maxKm / 111)), rLon = Math.min(6, Math.ceil(maxKm / (111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)))));
      let best: City | undefined, bestD = maxKm;
      for (let a = -rLat; a <= rLat; a++)
        for (let b = -rLon; b <= rLon; b++)
          for (const c of grid.get(cell(lat + a, lon + b)) ?? []) {
            const d = km({ lat, lon }, { lat: c[2], lon: c[3] });
            if (d < bestD) { bestD = d; best = c; }
          }
      return best && { city: best, km: bestD };
    },
    search(q, n = 8) {
      // ponytail: no populations in the list, so two towns of one name are told apart by country only ("Paris, France" first by name)
      const [name, where = ''] = q.split(',').map(fold);
      if (!name) return [];
      keys ??= cities.map((c) => fold(c[0]));
      const hits: [rank: number, c: City][] = [], seen = new Set<string>();
      cities.forEach((c, i) => {
        const k = keys![i];
        // ponytail: towns of one name in one country (three Yorks in the US) show once, the list's first; telling them apart needs regions in cities.json
        if (seen.has(k + c[1])) return;
        const rank = k === name ? 0 : k.startsWith(name) ? 1 : k.split(/[\s-]/).some((w) => w.startsWith(name)) ? 2 : -1;
        if (rank < 0 || (where && !(fold(c[1]) === where || fold(country(c[1])).startsWith(where)))) return;
        seen.add(k + c[1]);
        hits.push([rank, c]);
      });
      return hits.sort((a, b) => a[0] - b[0] || a[1][0].length - b[1][0].length || country(a[1][1]).localeCompare(country(b[1][1])))
        .slice(0, n).map(([, c]) => c);
    },
  };
}

/** "Lisbon" when a town is close, "Near Mammoth Lakes" for remote spots, undefined when nothing is within reach. */
export const townName = (g: Gazetteer, lat: number, lon: number) => {
  const n = g.nearest(lat, lon, 120);
  if (!n) return undefined;
  return { name: n.km <= 40 ? n.city[0] : `Near ${n.city[0]}`, country: n.city[1] };
};

let loaded: Promise<Gazetteer> | undefined;
/** Loads the bundled town list once (a separate, lazily loaded chunk). */
export const loadGazetteer = () =>
  (loaded ??= import('./data/cities.json').then((m) => gazetteer(m.default as unknown as City[])));

const regions = typeof Intl !== 'undefined' && 'DisplayNames' in Intl ? new Intl.DisplayNames(['en'], { type: 'region' }) : undefined;
export const country = (cc: string) => { try { return regions?.of(cc) ?? cc; } catch { return cc; } };
