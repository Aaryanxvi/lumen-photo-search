// Dev only: builds a natural-looking sample library in test-photos/ (gitignored).
// Downloads everyday photos from Unsplash (free licence) and writes realistic EXIF into each one:
// a capture date, GPS for the place it "was taken", and a camera, so places, trips and heatmaps have real data.
// Run: node scripts/sample-photos.mjs
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const piexif = createRequire(import.meta.url)('piexifjs');

const OUT = new URL('../test-photos/', import.meta.url);
const P = {
  home: [51.5072, -0.1276], // London: everyday photos
  lisbon: [38.7223, -9.1393], venice: [45.4408, 12.3155], zermatt: [46.0207, 7.7491], yosemite: [37.7456, -119.5936],
};
const CAMS = [['Google', 'Pixel 8'], ['Samsung', 'Galaxy S24'], ['FUJIFILM', 'X100V']];

// [Unsplash photo id, file name, place, date "YYYY-MM-DD HH:MM"]
const PHOTOS = [
  // everyday, at home
  ['photo-1518791841217-8f162f1e1131', 'cat-on-sofa', 'home', '2025-01-12 19:40'],
  ['photo-1574158622682-e40e69881006', 'cat-window', 'home', '2025-03-02 09:15'],
  ['photo-1495474472287-4d71bcdd2085', 'morning-coffee', 'home', '2025-02-18 08:05'],
  ['photo-1509042239860-f550ce710b93', 'latte', 'home', '2025-10-04 10:30'],
  ['photo-1513104890138-7c749659a591', 'pizza-night', 'home', '2025-04-25 20:10'],
  ['photo-1467003909585-2f8a72700288', 'dinner-plate', 'home', '2025-11-08 19:55'],
  ['photo-1476224203421-9ac39bcb3327', 'brunch', 'home', '2026-03-15 11:20'],
  ['photo-1464349095431-e9a21285b5f3', 'birthday-cake', 'home', '2025-07-19 17:45'],
  ['photo-1484101403633-562f891dc89a', 'desk-laptop', 'home', '2025-09-10 14:00'],
  ['photo-1497032628192-86f99bcd76bc', 'office-desk', 'home', '2026-01-21 15:30'],
  ['photo-1434030216411-0b793f4b4173', 'notes-writing', 'home', '2025-05-07 16:45'],
  ['photo-1517842645767-c639042777db', 'notebook', 'home', '2026-02-03 13:10'],
  ['photo-1450778869180-41d0601e046e', 'dog-walk-park', 'home', '2025-06-01 18:20'],
  ['photo-1449824913935-59a10b8d2000', 'city-street', 'home', '2025-08-23 12:40'],
  ['photo-1480714378408-67cf0d13bc1b', 'skyline-dusk', 'home', '2025-12-06 16:10'],
  ['photo-1513635269975-59663e0ac1ad', 'london-bridge', 'home', '2026-04-11 15:00'],
  ['photo-1490750967868-88aa4486c946', 'spring-flowers', 'home', '2026-04-26 10:05'],
  ['photo-1483728642387-6c3bdd6c93e5', 'snowy-street', 'home', '2026-01-09 08:40'],
  ['photo-1511632765486-a01980e01a18', 'friends-dinner', 'home', '2025-12-20 21:15'],
  ['photo-1529156069898-49953e39b3ac', 'friends-sunset', 'home', '2025-08-09 20:30'],
  // Yosemite, May 2025
  ['photo-1506744038136-46273834b3fb', 'valley-view', 'yosemite', '2025-05-17 07:30'],
  ['photo-1433086966358-54859d0ed716', 'waterfall', 'yosemite', '2025-05-17 13:10'],
  ['photo-1441974231531-c6227db76b6e', 'forest-light', 'yosemite', '2025-05-18 09:45'],
  ['photo-1447752875215-b2761acb3c5d', 'forest-path', 'yosemite', '2025-05-18 16:20'],
  ['photo-1500530855697-b586d89ba3ee', 'road-trip', 'yosemite', '2025-05-19 11:00'],
  // Lisbon, June 2025
  ['photo-1488646953014-85cb44e25828', 'travel-map', 'lisbon', '2025-06-20 10:00'],
  ['photo-1507525428034-b723cf961d3e', 'beach-sunset', 'lisbon', '2025-06-20 20:45'],
  ['photo-1414235077428-338989a2e8c0', 'restaurant', 'lisbon', '2025-06-21 21:00'],
  ['photo-1475924156734-496f6cac6ec1', 'sea-evening', 'lisbon', '2025-06-22 19:30'],
  ['photo-1519046904884-53103b34b206', 'shoreline-palms', 'lisbon', '2025-06-22 12:15'],
  // Venice, September 2025
  ['photo-1523906834658-6e24ef2386f9', 'venice-canal', 'venice', '2025-09-12 11:30'],
  ['photo-1502602898657-3e91760cbb34', 'city-landmark', 'venice', '2025-09-12 18:40'],
  ['photo-1514565131-fce0801e5785', 'city-night', 'venice', '2025-09-13 22:10'],
  ['photo-1504674900247-0877df9cc836', 'lunch', 'venice', '2025-09-14 13:20'],
  ['photo-1469474968028-56623f02e42e', 'lagoon-light', 'venice', '2025-09-14 18:05'],
  // Zermatt, February 2026
  ['photo-1519681393784-d120267933ba', 'stars-over-peaks', 'zermatt', '2026-02-14 22:30'],
  ['photo-1493246507139-91e8fad9978e', 'mountain-lake', 'zermatt', '2026-02-15 10:15'],
  ['photo-1470770841072-f978cf4d019e', 'cabin-by-lake', 'zermatt', '2026-02-15 15:40'],
  ['photo-1506905925346-21bda4d32df4', 'above-the-clouds', 'zermatt', '2026-02-16 09:00'],
  ['photo-1501785888041-af3ef285b470', 'alpine-lake', 'zermatt', '2026-02-16 14:30'],
];

const dms = (v) => {
  const a = Math.abs(v), d = Math.floor(a), m = Math.floor((a - d) * 60), s = Math.round(((a - d) * 60 - m) * 60 * 100);
  return [[d, 1], [m, 1], [s, 100]];
};
const jitter = () => (Math.random() - 0.5) * 0.02; // ~1 km, so a trip is not one single point

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const ok = [];
for (const [i, [id, name, place, when]] of PHOTOS.entries()) {
  const url = `https://images.unsplash.com/${id}?w=1600&q=75&fm=jpg&fit=max`;
  try {
    const res = await fetch(url);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!res.ok || buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error(`HTTP ${res.status}`);
    const [lat, lon] = P[place].map((v) => v + jitter());
    const [make, model] = CAMS[i % CAMS.length];
    const stamp = when.replace(/-/g, ':') + ':00';
    const exif = piexif.dump({
      '0th': { [piexif.ImageIFD.Make]: make, [piexif.ImageIFD.Model]: model, [piexif.ImageIFD.DateTime]: stamp },
      Exif: { [piexif.ExifIFD.DateTimeOriginal]: stamp, [piexif.ExifIFD.DateTimeDigitized]: stamp },
      GPS: {
        [piexif.GPSIFD.GPSLatitudeRef]: lat >= 0 ? 'N' : 'S', [piexif.GPSIFD.GPSLatitude]: dms(lat),
        [piexif.GPSIFD.GPSLongitudeRef]: lon >= 0 ? 'E' : 'W', [piexif.GPSIFD.GPSLongitude]: dms(lon),
      },
    });
    const out = Buffer.from(piexif.insert(exif, buf.toString('binary')), 'binary');
    const file = `${name}.jpg`;
    writeFileSync(new URL(file, OUT), out);
    ok.push({ file, taken: when });
    console.log('ok  ', file, Math.round(out.length / 1024), 'KB');
  } catch (e) {
    console.log('skip', name, id, e.message);
  }
}
writeFileSync(new URL('index.json', OUT), JSON.stringify(ok, null, 1));
console.log(`${ok.length} of ${PHOTOS.length} photos in test-photos/ (${readdirSync(OUT).length - 1} files)`);
