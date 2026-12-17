import { describe, expect, it } from 'vitest';
import { mosaic, sections } from './mosaic';
import { calendar, collections, duplicates, fixCollections, freeable, level, places, spread, trips, weekHour } from './insights';
import { DET, alignment, cropFor, decodeYunet, group, maybeSame, oneEach, pairKey, upright } from './faces';
import { BAR, cards, partOfDay, recap, storyAt, storyLength } from './recap';
import { SHARP, bestFrame, byFile, chance, closest, cosAt, cutoffAbove, hasPhrase, inDates, joinTexts, parseQuery, rank, results, score, terms, textFrame } from './search';
import { fit } from './map';
import { gazetteer, townName, type City } from './geo';
import { CLIP_ID, decodeIndex, encodeIndex } from './indexfile';
import { confident } from './ocr';
import { dateRange, mediaN, osOf } from './util';
import { folderTip, needsConvert, uniqueNames } from './folder';
import { hasPerson, readSidecar, sidecarFor, withSidecar } from './takeout';
import { embeddedJpegs, frameTimes } from './media';
import { arc, ease, facing, flight, flightMs, toVec, wrapLon } from './math3d';

const v = (...xs: number[]) => { const a = Float32Array.from(xs); const n = Math.hypot(...xs); return a.map((x) => x / n); };
const at = (s: string) => +new Date(s);

describe('search', () => {
  const hit = (score: number) => ({ item: null, score });
  it('ranks by cosine', () => {
    const items = [{ id: 'a', emb: v(1, 0) }, { id: 'b', emb: v(0, 1) }, { id: 'c', emb: v(0.9, 0.1) }];
    expect(rank(items, v(1, 0)).map((h) => h.item.id)).toEqual(['a', 'c', 'b']);
  });

  it('turns SigLIP scores into a chance of a match', () => {
    expect(chance(cosAt(0.003))).toBeCloseTo(0.003, 6);
    expect(chance(0.2)).toBeGreaterThan(0.99);
    expect(chance(0)).toBeLessThan(1e-5);
    expect(cutoffAbove([hit(0.3), hit(0.2), hit(0.1)], 0.25, 1, 2)).toBe(2); // at least `least`
  });

  it('matches text read from photos by whole words, plurals included', () => {
    expect(terms('Maps, entries & the bus')).toEqual(['map', 'entry', 'the', 'bus']);
    expect(hasPhrase('Invoice No 4411 total £20', 'total £20')).toBe(true);
    expect(hasPhrase('Product roadmap', 'map')).toBe(false);
    expect(hasPhrase('Add payment information', 'payment info')).toBe(false);
    expect(hasPhrase('Two maps of Lisbon', 'map')).toBe(true);
    expect(hasPhrase('Settings › Business portfolio', 'business portfolios')).toBe(true);
    expect(hasPhrase('Goal based agents', 'goal-based agents')).toBe(true);
    expect(hasPhrase('anything', '   ')).toBe(false);
    // the words in order, with at most three other words between neighbours
    expect(hasPhrase('First-order predicate logic', 'first order logic')).toBe(true);
    expect(hasPhrase('payment and card billing details information', 'payment information')).toBe(false); // four between
    expect(hasPhrase('information about your payment', 'payment information')).toBe(false);               // wrong order
    expect(hasPhrase('order order first order of the logic', 'first order logic')).toBe(true);            // a later start still matches
  });

  // a library of 60 unrelated photos (cosine about 0 ± 0.016 to the query), plus the photos under test
  const q = v(1, 0), like = (c: number) => v(c, Math.sqrt(1 - c * c));
  const library = Array.from({ length: 60 }, (_, i) => ({ id: `bg${i}`, emb: like(0.016 * Math.sin(i * 1.7)), text: 'Hello world' }));
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

  it('shows photos that look like the query or say it, those that show it first', () => {
    const shows = { id: 'shows', emb: like(0.12) };                  // a clear match by content
    const says = { id: 'says', emb: like(0), text: 'Your receipt' };  // only its text matches
    expect(ids(results([...library, says, shows], q, 'receipt'))).toEqual(['shows', 'says']);
    expect(ids(results([...library, says, shows], q, 'receipts'))).toEqual(['shows', 'says']); // plural query
  });

  it('keeps every strong match of a broad query, not only those near the best', () => {
    const best = { id: 'best', emb: like(0.13) }, broad = [0.09, 0.093, 0.096].map((c, i) => ({ id: `b${i}`, emb: like(c) }));
    expect(ids(results([...library, best, ...broad], q, 'terminal')).sort()).toEqual(['b0', 'b1', 'b2', 'best']);
  });

  it('asks more of look-alikes once the words themselves are found in photos', () => {
    const weak = { id: 'weak', emb: like(0.045) }, says = { id: 'says', emb: like(0), text: 'sudo ufw enable' };
    expect(ids(results([...library, weak], q, 'ufw'))).toEqual(['weak']);
    expect(ids(results([...library, weak, says], q, 'ufw'))).toEqual(['says']);
  });

  it('in a small pool (a date or place filter), keeps to the chance and the distance to the best', () => {
    const few = [0.15, 0.14, 0.05].map((c, i) => ({ id: `f${i}`, emb: like(c) }));
    expect(ids(results(few, q, 'sunset'))).toEqual(['f0', 'f1']);
  });

  it('ranks every photo for "Show more", the ones below the cutoff after those shown', () => {
    const few = [0.05, 0.15, 0.14].map((c, i) => ({ id: `f${i}`, emb: like(c) }));
    expect(ids(closest(few, q))).toEqual(['f1', 'f2', 'f0']);
    expect(ids(results(few, q, 'sunset'))).toEqual(['f1', 'f2']); // so "Show more" adds f0
  });

  it('shows nothing when no photo is a likely match ("Show more" still has the closest ones)', () => {
    expect(results(library, q, 'cat')).toEqual([]);
    expect(closest(library, q)).toHaveLength(60);
    expect(results([], q, 'cat')).toEqual([]);
  });

  it('reads each model on its own scale (sharper search: SigLIP2-Large has a lower bias)', () => {
    expect(chance(cosAt(0.003, SHARP), SHARP)).toBeCloseTo(0.003, 6);
    expect(chance(0.08, SHARP)).toBeLessThan(chance(0.08) / 10);
    // at cosine 0.07 a photo is a likely match for the search model, not for the larger one
    const near = { id: 'near', emb: like(0.07) }, best = { id: 'best', emb: like(0.071) };
    expect(ids(results([...library, near, best], q, 'x'))).toEqual(['best', 'near']);
    expect(ids(results([...library, near, best], q, 'x', SHARP))).toEqual([]);
  });
});

describe('insights', () => {
  it('calendar ends on Sunday and counts days', () => {
    const now = at('2026-12-03T12:00'); // a Thursday
    const days = calendar([at('2026-12-01T09:00'), at('2026-12-01T18:00'), at('2020-01-01')], now);
    expect(days).toHaveLength(371);
    expect(days.at(-1)!.d.getDay()).toBe(0);
    expect(days[0].d.getDay()).toBe(1);
    expect(days.reduce((s, d) => s + d.n, 0)).toBe(2);
    expect(level(0, 10)).toBe(0);
    expect(level(10, 10)).toBe(4);
    expect(level(1, 10)).toBe(1);
  });

  it('weekHour is Monday first', () => {
    const g = weekHour([at('2026-11-30T08:30')]); // Monday
    expect(g[0][8]).toBe(1);
  });

  it('finds trips away from home and skips everyday photos', () => {
    const home = { lat: 51.5, lon: -0.1 }, goa = { lat: 15.5, lon: 73.8 };
    const ps = [
      ...Array.from({ length: 40 }, (_, i) => ({ path: `h${i}`, taken: at('2026-01-01') + i * 864e5 * 3, ...home })),
      ...Array.from({ length: 20 }, (_, i) => ({ path: `g${i}`, taken: at('2026-06-10T10:00') + i * 6 * 36e5, ...goa })),
    ];
    const t = trips(ps);
    expect(t).toHaveLength(1);
    expect(t[0].paths[0]).toBe('g0');
    expect(places(ps)[0].paths).toHaveLength(40);
  });

  it('groups burst shots as similar, offers only true copies, and never pairs a RAW with its JPEG', () => {
    const ps = [
      { path: 'f/a.jpg', taken: 1, size: 10, emb: v(1, 0, 0) },
      { path: 'f/b.jpg', taken: 2, size: 30, emb: v(0.999, 0.01, 0) }, // a burst frame: similar, not a copy
      { path: 'f/z copy of b.jpg', taken: 2, size: 30, emb: v(0.999, 0.01, 0) }, // a true copy of b
      { path: 'f/c.jpg', taken: 3, size: 10, emb: v(0, 1, 0) },
      { path: 'f/IMG_1.CR2', taken: 5, size: 900, emb: v(0, 0, 1) },
      { path: 'f/IMG_1.JPG', taken: 5, size: 90, emb: v(0, 0.001, 1) },
    ];
    const d = duplicates(ps);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ keep: 'f/b.jpg', copies: ['f/z copy of b.jpg'], bytes: 30 });
    expect(d[0].paths.sort()).toEqual(['f/a.jpg', 'f/b.jpg', 'f/z copy of b.jpg']);
  });

  it('applies the user\'s corrections to the collections', () => {
    const cs = [{ name: 'Snow', paths: ['a', 'b'] }, { name: 'Dogs', paths: ['c'] }, { name: 'Cars', paths: ['d'] }];
    const fix = { hidden: ['Cars'], out: { Snow: ['a', 'b'], Dogs: ['zz'] }, in: { Snow: ['c', 'gone'], Lakes: ['a'] } };
    // Snow lost both wrong photos and was given c; Cars is off the list; Lakes exists only because the user filled it
    expect(fixCollections(cs, fix, (p) => p !== 'gone')).toEqual([{ name: 'Snow', paths: ['c'] }, { name: 'Dogs', paths: ['c'] }, { name: 'Lakes', paths: ['a'] }]);
    expect(fixCollections(cs, { hidden: [], out: {}, in: {} }, () => true)).toEqual(cs);
  });
  it('assigns collections and spreads picks', () => {
    const c = collections([{ path: 'x', emb: v(1, 0) }, { path: 'y', emb: v(0, 1) }], [{ name: 'Beach', emb: v(1, 0) }], 0.5);
    expect(c).toEqual([{ name: 'Beach', paths: ['x'] }]);
    expect(spread([1, 2, 3, 4, 5], 3)).toEqual([1, 3, 5]);
  });
});

describe('one-sentence filters', () => {
  const now = at('2026-12-03T12:00');
  const isPlace = (s: string) => (s === 'lisbon' ? 'Lisbon' : undefined);
  it('keeps the words each filter came from, so the search box can take one out', () => {
    const a = parseQuery('sunset in Lisbon from 2024', now, isPlace);
    expect(a.labels).toEqual(['2024', 'Lisbon']);
    expect(a.raw).toEqual(['from 2024', 'in lisbon']);
    expect(parseQuery('cats', now).raw).toEqual([]);
  });

  it('reads years, months, relative dates and places', () => {
    const a = parseQuery('beach photos from 2024', now);
    expect(a).toMatchObject({ text: 'beach', from: at('2024-01-01T00:00'), to: at('2025-01-01T00:00'), labels: ['2024'] });
    expect(parseQuery('receipts last month', now)).toMatchObject({ text: 'receipts', labels: ['November 2026'] });
    expect(parseQuery('sunsets in august 2023', now).labels).toEqual(['August 2023']);
    expect(parseQuery('snow in december', now)).toMatchObject({ text: 'snow', month: 11 });
    expect(parseQuery('sunset in Lisbon', now, isPlace)).toMatchObject({ text: 'sunset', place: 'Lisbon' });
    expect(parseQuery('dog in snow', now, isPlace)).toMatchObject({ text: 'dog snow' });
    // a place alone needs no "in"; inside a longer sentence it is still an ordinary word
    expect(parseQuery('Lisbon', now, isPlace)).toMatchObject({ text: '', place: 'Lisbon', raw: ['lisbon'] });
    expect(parseQuery('Lisbon 2024', now, isPlace)).toMatchObject({ text: '', place: 'Lisbon', labels: ['2024', 'Lisbon'] });
    expect(parseQuery('lisbon sunset', now, isPlace)).toMatchObject({ text: 'lisbon sunset', labels: [] });
    expect(parseQuery('photos from 2025', now).text).toBe('');
    expect(inDates(a, at('2024-06-01'))).toBe(true);
    expect(inDates(a, at('2023-06-01'))).toBe(false);
  });

  it('finds the nearest town', () => {
    const g = gazetteer([['Lisbon', 'PT', 38.717, -9.133], ['Porto', 'PT', 41.15, -8.61]]);
    expect(g.nearest(38.7, -9.1)?.city[0]).toBe('Lisbon');
    expect(townName(g, 38.2, -9.1)?.name).toBe('Near Lisbon');
    expect(g.nearest(0, 0)).toBeUndefined();
  });

  it('names a place after its city, not a district inside it', async () => {
    const g = gazetteer((await import('./data/cities.json')).default as unknown as City[]);
    expect(townName(g, 37.791, -122.406)?.name).toBe('San Francisco'); // Chinatown; the list once said so, or "Noe Valley" nearby
    expect(townName(g, 53.505, 9.973)?.name).toBe('Hamburg'); // was "Harburg"
    expect(townName(g, -33.8, 151.2)?.name).toBe('Sydney'); // was "North Sydney"
  });

  it('finds a town by name, for setting a place by hand', async () => {
    const g = gazetteer((await import('./data/cities.json')).default as unknown as City[]);
    expect(g.search('lisbon')[0]).toEqual(['Lisbon', 'PT', expect.any(Number), expect.any(Number)]); // exact name first
    expect(g.search('zurich')[0][0]).toBe('Zürich'); // accents need not be typed
    expect(g.search('paris, united states').every((c) => c[1] === 'US')).toBe(true); // after a comma: the country
    expect(g.search('paris, fr')[0].slice(0, 2)).toEqual(['Paris', 'FR']);
    expect(g.search('new york')[0][0]).toBe('New York City');
    expect(g.search('jersey').some((c) => c[0] === 'New Jersey' || c[0] === 'Jersey City')).toBe(true);
    expect(g.search('york').filter((c) => c[0] === 'York' && c[1] === 'US').length).toBe(1); // one row per name and country: rows that look the same cannot be told apart
    expect(g.search('  ')).toEqual([]);
    expect(g.search('a').length).toBe(8);
  });
});

describe('Google Takeout', () => {
  it('pairs each photo with its .json file', () => {
    const dir = new Set([
      'IMG_1.jpg.supplemental-metadata.json', 'IMG_2.jpg.json', 'IMG_2.jpg(1).json', 'IMG_3.jpg.supplemental-metadata(2).json',
      'IMG_4.HEIC.supplemental-metadata.json', 'a-long-file-name-from-a-phone-camera.jpg.suppl.json', 'metadata.json',
    ]);
    expect(sidecarFor('IMG_1.jpg', dir)).toBe('IMG_1.jpg.supplemental-metadata.json');
    expect(sidecarFor('IMG_2.jpg', dir)).toBe('IMG_2.jpg.json');                              // exports before late 2024
    expect(sidecarFor('IMG_2(1).jpg', dir)).toBe('IMG_2.jpg(1).json');                        // a second photo of the same name
    expect(sidecarFor('IMG_3(2).jpg', dir)).toBe('IMG_3.jpg.supplemental-metadata(2).json');
    expect(sidecarFor('IMG_1-edited.jpg', dir)).toBe('IMG_1.jpg.supplemental-metadata.json'); // an edit shares the original's
    expect(sidecarFor('IMG_4.MP4', dir)).toBe('IMG_4.HEIC.supplemental-metadata.json');       // a Live Photo's video
    // names are cut to 46 characters before ".json"
    expect(sidecarFor('a-long-file-name-from-a-phone-camera.jpg', dir)).toBe('a-long-file-name-from-a-phone-camera.jpg.suppl.json');
    expect(sidecarFor('IMG_9.jpg', dir)).toBeUndefined();
    expect(sidecarFor('metadata', dir)).toBeUndefined();
  });

  it('reads the date, the place and the people', () => {
    const s = readSidecar(JSON.stringify({
      title: 'IMG_1.jpg', photoTakenTime: { timestamp: '1700000000' },
      geoData: { latitude: 0, longitude: 0 }, geoDataExif: { latitude: 38.7, longitude: -9.1 },
      people: [{ name: 'Alice Smith' }, { name: ' Mum ' }, {}],
    }));
    expect(s).toEqual({ taken: 1700000000000, lat: 38.7, lon: -9.1, people: ['Alice Smith', 'Mum'] });
    expect(readSidecar('{"title":"An album"}')).toEqual({ taken: undefined, lat: undefined, lon: undefined, people: [] });
    expect(readSidecar('not json')).toEqual({ people: [] });
  });

  it('fills in only what the photo itself lacks', () => {
    const s = { taken: 1000, lat: 38.7, lon: -9.1, people: ['Mum'] };
    // no date in the photo (its date is the file's) and no place: both come from the Takeout file
    expect(withSidecar({ taken: 5, mtime: 5 }, s)).toEqual({ taken: 1000, mtime: 5, lat: 38.7, lon: -9.1, people: ['Mum'] });
    // the photo's own date and place win
    expect(withSidecar({ taken: 7, mtime: 5, lat: 1, lon: 2 }, s)).toEqual({ taken: 7, mtime: 5, lat: 1, lon: 2, people: ['Mum'] });
    expect(withSidecar({ taken: 5, mtime: 5 })).toEqual({ taken: 5, mtime: 5 });
  });

  it('finds people by name in a search', () => {
    const known = ['Alice Smith', 'Mum', 'Bob'];
    const isPerson = (s: string) => known.find((n) => n.toLowerCase() === s || n.toLowerCase().startsWith(`${s} `))?.slice(0, s.length);
    const now = at('2026-12-03T12:00'), isPlace = (s: string) => (s === 'lisbon' ? 'Lisbon' : undefined);
    expect(parseQuery('mum at the wedding', now, isPlace, isPerson)).toMatchObject({ text: 'at the wedding', people: ['Mum'], raw: ['mum'] });
    const a = parseQuery('photos of Alice and Bob in Lisbon from 2024', now, isPlace, isPerson);
    expect(a).toMatchObject({ text: '', place: 'Lisbon', people: ['Alice', 'Bob'], labels: ['2024', 'Lisbon', 'Alice', 'Bob'], raw: ['from 2024', 'in lisbon', 'of alice', 'and bob'] });
    expect(parseQuery('alice smith birthday cake', now, isPlace, isPerson)).toMatchObject({ text: 'birthday cake', people: ['Alice Smith'] });
    expect(parseQuery('dog with bob', now, isPlace, isPerson)).toMatchObject({ text: 'dog', people: ['Bob'], raw: ['with bob'] });
    expect(parseQuery('mum', now).people).toEqual([]); // nobody is known: an ordinary word
    expect(hasPerson(['Alice Smith'], 'alice')).toBe(true);
    expect(hasPerson(['Alice Smith'], 'alice smith')).toBe(true);
    expect(hasPerson(['Alicia'], 'alic')).toBe(false);
    expect(hasPerson(undefined, 'alice')).toBe(false);
  });

  it('keeps people in the portable index', async () => {
    const p = { path: 'a.jpg', name: 'a.jpg', size: 1, mtime: 1, w: 1, h: 1, taken: 1, thumb: new Blob(['T']), emb: v(1, 0), people: ['Mum'] };
    expect((await decodeIndex(encodeIndex([p])))!.photos[0].people).toEqual(['Mum']);
  });
});

describe('portable index', () => {
  it('round-trips photos through the index file', async () => {
    const p = (path: string, e: number[], t: string) => ({
      path, name: path, size: 10, mtime: 5, w: 4, h: 3, taken: 99, lat: 1.5, camera: 'X', text: 'hello',
      thumb: new Blob([t], { type: 'image/webp' }), emb: Float32Array.from(e),
    });
    const blob = encodeIndex([p('a.jpg', [1, 0], 'AAA'), p('b/c.jpg', [0, 1], 'BB')]);
    const back = (await decodeIndex(blob))!.photos;
    expect(back.map((x) => x.path)).toEqual(['a.jpg', 'b/c.jpg']);
    expect([...back[1].emb]).toEqual([0, 1]);
    expect(await back[0].thumb.text()).toBe('AAA');
    expect(await back[1].thumb.text()).toBe('BB');
    expect(back[0]).toMatchObject({ lat: 1.5, camera: 'X', text: 'hello', taken: 99 });
    expect(await decodeIndex(new Blob(['nope, not an index']))).toBeUndefined();
  });

  it('reads an index made with CLIP, so it can be upgraded from its thumbnails', async () => {
    const json = new TextEncoder().encode(JSON.stringify({ model: CLIP_ID, dims: 2, photos: [{ path: 'a.jpg', name: 'a.jpg', size: 1, mtime: 1, w: 1, h: 1, taken: 1, t: [0, 1] }] }));
    const head = new DataView(new ArrayBuffer(12));
    [...'LUMN'].forEach((c, i) => head.setUint8(i, c.charCodeAt(0)));
    head.setUint32(4, 1, true);
    head.setUint32(8, json.length, true);
    const back = (await decodeIndex(new Blob([head.buffer, json, Float32Array.of(1, 0).buffer, 'T'])))!.photos;
    expect([...back[0].emb]).toEqual([1, 0]);
    expect(await back[0].thumb.text()).toBe('T');
  });

  it('carries albums, so they survive the browser’s data being cleared (files without them read as before)', async () => {
    const p = { path: 'a.jpg', name: 'a.jpg', size: 1, mtime: 1, w: 1, h: 1, taken: 1, thumb: new Blob(['T']), emb: v(1, 0) };
    const albums = [{ id: 'al1', name: 'Trip', created: 5, paths: ['a.jpg'] }, { id: 'al2', name: 'Cats', created: 6, paths: [], query: 'cats' }];
    expect((await decodeIndex(encodeIndex([p], albums)))!.albums).toEqual(albums);
    expect((await decodeIndex(encodeIndex([p])))!.albums).toEqual([]);
  });

  it('keeps the CLIP and sharper-search embeddings out of the index file', async () => {
    const p = { path: 'a.jpg', name: 'a.jpg', size: 1, mtime: 1, w: 1, h: 1, taken: 1, thumb: new Blob(['T']), emb: v(1, 0), clip: v(0, 1), sharp: v(1, 1) };
    const back = (await decodeIndex(encodeIndex([p])))!.photos;
    expect(back[0].clip).toBeUndefined();
    expect(back[0].sharp).toBeUndefined();
  });
});

describe('text reading filter', () => {
  it('keeps the words Tesseract is sure of, one by one', () => {
    const w = (text: string, confidence: number) => ({ text, confidence });
    expect(confident([w('INVOICE', 91), w('4411', 88), w('~=—', 12), w('Apples', 64)])).toBe('INVOICE 4411 Apples');
    expect(confident([w('ee', 8), w('——', 3)])).toBe('');
  });
});

describe('util', () => {
  it('formats date ranges and unique export names', () => {
    expect(dateRange(at('2024-08-09'), at('2024-08-11'))).toBe('9–11 Aug 2024');
    expect(dateRange(at('2024-07-28'), at('2024-08-03'))).toBe('28 Jul – 3 Aug 2024');
    expect(dateRange(at('2023-12-20'), at('2024-08-03'))).toBe('Dec 2023 – Aug 2024');
    expect(uniqueNames(['a.jpg', 'A.jpg', 'b'])).toEqual(['a.jpg', 'A (2).jpg', 'b']);
  });
});

describe('places', () => {
  it('keeps one city together across grid lines', () => {
    const ps = [{ path: 'a', taken: 0, lat: 51.507, lon: -0.09 }, { path: 'b', taken: 0, lat: 51.51, lon: -0.11 }, { path: 'c', taken: 0, lat: 38.72, lon: -9.14 }];
    expect(places(ps).map((p) => p.paths)).toEqual([['a', 'b'], ['c']]);
  });
});

describe('duplicates across dates', () => {
  it('finds a re-saved copy taken years apart', () => {
    let s = 1;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
    const base = Array.from({ length: 512 }, rnd), n = Math.hypot(...base);
    const unitv = (xs: number[]) => { const m = Math.hypot(...xs); return Float32Array.from(xs, (x) => x / m); };
    const others = Array.from({ length: 30 }, (_, i) => ({ path: `o${i}`, taken: i * 864e5, size: 1, emb: unitv(Array.from({ length: 512 }, rnd)) }));
    const a = { path: 'orig', taken: 0, size: 9, emb: unitv(base.map((x) => x / n)) };
    const b = { path: 'copy', taken: 4e11, size: 5, emb: unitv(base.map((x) => x / n + rnd() * 0.004)) };
    const d = duplicates([a, ...others, b]);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ keep: 'orig', paths: expect.arrayContaining(['orig', 'copy']) });
  });
});

describe('videos', () => {
  it('score a video by its best frame, and find that frame', () => {
    const vid = { emb: v(1, 1), video: { frames: [v(0, 1), v(1, 0)] } };
    expect(score(vid, v(1, 0))).toBeCloseTo(1);
    expect(bestFrame(vid, v(1, 0))).toBe(1);
    expect(rank([{ emb: v(1, 1) }, vid], v(1, 0))[0].item).toBe(vid);
  });

  it('round-trips video frames through the index file (version 2)', async () => {
    const p = {
      path: 'clip.mp4', name: 'clip.mp4', size: 1, mtime: 1, w: 2, h: 2, taken: 3,
      thumb: new Blob(['T'], { type: 'image/webp' }), emb: Float32Array.from([1, 0]),
      video: { duration: 8, times: [2, 6], frames: [Float32Array.from([0, 1]), Float32Array.from([1, 0])] },
    };
    const still = { path: 'a.jpg', name: 'a.jpg', size: 1, mtime: 1, w: 2, h: 2, taken: 3, thumb: new Blob(['S']), emb: Float32Array.from([0, 1]) };
    const back = (await decodeIndex(encodeIndex([p, still])))!.photos;
    expect(back[0].video).toMatchObject({ duration: 8, times: [2, 6] });
    expect([...back[0].video!.frames[1]]).toEqual([1, 0]);
    expect([...back[1].emb]).toEqual([0, 1]);
    expect(await back[1].thumb.text()).toBe('S');
    expect(back[0].video!.texts).toBeUndefined();
    p.video = { ...p.video, texts: ['', 'EXIT'] } as typeof p.video;
    expect((await decodeIndex(encodeIndex([p])))!.photos[0].video!.texts).toEqual(['', 'EXIT']);
  });

  it('takes a still every 4 s, at most 60 of them, each in the middle of its stretch', () => {
    expect(frameTimes(0)).toEqual([0]);
    expect(frameTimes(8)).toEqual([2, 6]);
    expect(frameTimes(240)).toHaveLength(60);
    const t = frameTimes(600); // a 10-minute clip: every 10 s (it was every 50 s with 12)
    expect(t).toHaveLength(60);
    expect(t[0]).toBe(5);
    expect(t[1] - t[0]).toBeCloseTo(10);
    expect(t.at(-1)).toBe(595);
  });

  it('joins the text of its stills, and finds the still that says the words', () => {
    expect(joinTexts(['', 'EXIT here', ' EXIT here ', 'Gate 12'])).toBe('EXIT here\nGate 12');
    const vid = { video: { texts: ['', 'Welcome to Lisbon', 'departure gate 12 boarding'] } };
    expect(textFrame(vid, 'gate 12')).toBe(2);
    expect(textFrame(vid, 'lisbon')).toBe(1);
    expect(textFrame(vid, 'porto')).toBe(-1);
    expect(textFrame({}, 'gate')).toBe(-1);
  });

  it('keeps one face per person of a video: the clearest, with its still', () => {
    const f = (emb: Float32Array, score: number, side: number, t: number) => ({ box: [0, 0, side, side] as [number, number, number, number], score, emb, t });
    const a = v(1, 0), a2 = v(0.95, 0.31), b = v(0, 1);
    const kept = oneEach([f(a, 0.9, 0.1, 2), f(a2, 0.95, 0.3, 6), f(b, 0.8, 0.2, 10), f(a, 0.9, 0.2, 14)]);
    expect(kept).toHaveLength(2);
    expect(kept.map((x) => x.t!).sort((x, y) => x - y)).toEqual([6, 10]);
  });
});

describe('map', () => {
  it('fits the view around the places', () => {
    const f = fit([{ lat: 51.5, lon: -0.1 }, { lat: 38.7, lon: -9.1 }], 2);
    expect(f.width / f.height).toBeCloseTo(2);
    expect(f.x).toBeLessThan(-9.1 * f.k);
    expect(f.x + f.width).toBeGreaterThan(-0.1 * f.k);
  });
});

describe('globe and 3D photo maths', () => {
  const near = (a: number[], b: number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 6));
  it('puts latitude and longitude on the sphere the way the texture is wrapped', () => {
    near(toVec(0, 0), [1, 0, 0]);
    near(toVec(90, 0), [0, 1, 0]);
    near(toVec(0, 90), [0, 0, -1]);   // east turns towards −Z
    near(toVec(0, -90), [0, 0, 1]);
    near(toVec(0, 180), [-1, 0, 0]);
    expect(Math.hypot(...toVec(51.5, -0.12))).toBeCloseTo(1, 9);
    expect(arc({ lat: 0, lon: 0 }, { lat: 0, lon: 90 })).toBeCloseTo(Math.PI / 2, 9);
    expect(arc({ lat: 51.5, lon: -0.12 }, { lat: 51.5, lon: -0.12 })).toBeCloseTo(0, 6);
  });
  it('wraps longitude into −180…180', () => {
    expect(wrapLon(190)).toBe(-170);
    expect(wrapLon(-190)).toBe(170);
    expect(wrapLon(540)).toBe(-180);
    expect(wrapLon(12)).toBe(12);
  });
  it('flies from place to place: exact ends, the short way round, higher in the middle', () => {
    const tokyo = { lat: 35, lon: 170, dist: 2.2 }, hawaii = { lat: 20, lon: -160, dist: 2.2 };
    expect(flight(tokyo, hawaii, 0)).toEqual(tokyo);
    const end = flight(tokyo, hawaii, 1);
    near([end.lat, end.lon, end.dist], [20, -160, 2.2]);
    const mid = flight(tokyo, hawaii, 0.5);
    expect(Math.abs(mid.lon)).toBeGreaterThan(170);          // across the date line, not back over Europe
    expect(mid.lat).toBeCloseTo(27.5, 6);
    expect(mid.dist).toBeGreaterThan(2.2);                   // rises mid-flight
    expect(flight(tokyo, tokyo, 0.5).dist).toBeCloseTo(2.2, 6); // no hop when going nowhere
    expect(flight(tokyo, hawaii, 2)).toEqual(flight(tokyo, hawaii, 1)); // t is clamped
    expect(flightMs(tokyo, tokyo)).toBeCloseTo(900, 3);
    expect(flightMs(tokyo, { lat: -35, lon: -10, dist: 2 })).toBe(2400);
    expect(ease(0)).toBe(0); expect(ease(0.5)).toBe(0.5); expect(ease(1)).toBe(1);
  });
  it('knows which markers are on the near side', () => {
    const cam = toVec(50, 0).map((x) => x * 3);
    expect(facing(toVec(45, 10), cam)).toBe(true);
    expect(facing(toVec(-50, 180), cam)).toBe(false);
    expect(facing(toVec(-30, 0), cam)).toBe(false);          // 80° away: beyond the horizon at this distance
  });
});

describe('camera RAW and TIFF', () => {
  // a tiny JPEG: start, one app segment, a frame header of the given type, a scan with data, end
  const jpeg = (sof: number, data: number[]) => [0xff, 0xd8, 0xff, 0xe1, 0, 4, 1, 2, 0xff, sof, 0, 3, 9, 0xff, 0xda, 0, 2, ...data, 0xff, 0xd9];
  it('finds the embedded previews, largest first, and skips the lossless sensor data', () => {
    const small = jpeg(0xc0, [1, 0xff, 0, 2]), big = jpeg(0xc2, [1, 2, 3, 4, 5, 6, 0xff, 0xd3, 7]), lossless = jpeg(0xc3, Array(40).fill(5));
    const file = Uint8Array.from([7, 7, 0xff, 0xd8, 0xff, 0, ...small, 9, ...lossless, ...big, 1]);
    const found = embeddedJpegs(file).map(([a, b]) => b - a);
    expect(found).toEqual([big.length, small.length]);
  });
  it('knows which formats need converting', () => {
    expect(['a.NEF', 'b.cr3', 'c.dng', 'd.tif', 'e.TIFF', 'f.heic'].every(needsConvert)).toBe(true);
    expect(['a.jpg', 'b.png', 'c.webp', 'd.mp4'].some(needsConvert)).toBe(false);
  });
});

describe('the folder window hint', () => {
  it('knows the system from the browser', () => {
    expect(osOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0')).toBe('windows');
    expect(osOf('macOS')).toBe('mac');
    expect(osOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15')).toBe('mac');
    expect(osOf('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe('linux');
    expect(osOf('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36')).toBe('other');
    expect(osOf('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('other');
  });
  it('names the button each system shows', () => {
    expect(folderTip('windows', true)).toMatch(/hides your photos.*click Select Folder\.$/);
    expect(folderTip('mac', true)).toMatch(/greys your photos out.*click Select\.$/);
    expect(folderTip('linux', true)).toMatch(/may hide your photos.*click Select\.$/);
    expect(folderTip('mac', false)).toMatch(/confirm at the bottom\.$/); // Safari, Firefox
    expect(folderTip('windows', false)).toMatch(/click Select Folder\.$/); // Firefox uses the same Windows window
  });
});

describe('free up space', () => {
  const p = (path: string, size: number, o: object = {}) => ({ path, name: path.split('/').pop()!, size, taken: 0, ...o });
  it('offers duplicate extras and screenshots, counts each file once, and lists large videos apart', () => {
    const ps = [
      p('f/a.jpg', 100, { camera: 'X' }), p('f/a-copy.jpg', 90, { camera: 'X' }),
      p('f/Screenshot 2026-01-01.png', 40), p('f/looks-like-one.png', 30), p('f/looks-like-one-but-camera.jpg', 20, { camera: 'X' }),
      p('f/kept-in-album.png', 10), p('f/holiday.mp4', 80e6, { video: {} }), p('f/clip.mp4', 5e6, { video: {} }),
    ];
    const dups = [{ copies: ['f/a-copy.jpg'] }, { copies: ['f/Screenshot 2026-01-01.png'] }];
    const looks = new Set(['f/looks-like-one.png', 'f/looks-like-one-but-camera.jpg', 'f/kept-in-album.png']);
    const c = freeable(ps, dups, looks, new Set(['f/kept-in-album.png']));
    expect(c.dupes.paths).toEqual(['f/a-copy.jpg', 'f/Screenshot 2026-01-01.png']);
    expect(c.shots.paths.sort()).toEqual(['f/Screenshot 2026-01-01.png', 'f/looks-like-one.png']); // not the camera photo, not the album's
    expect(c.videos).toEqual({ paths: ['f/holiday.mp4'], bytes: 80e6 });
    expect(c.bytes).toBe(90 + 40 + 30); // the screenshot that is also a duplicate counts once; videos are not in the headline
  });
});

describe('your year in photos', () => {
  const day = (m: number, d: number, h = 12) => +new Date(2025, m, d, h);
  const ps = [
    { path: 'a', taken: day(0, 5) }, { path: 'b', taken: day(4, 16, 18) }, { path: 'c', taken: day(4, 17, 18) }, { path: 'd', taken: day(4, 17, 19) },
    { path: 'e', taken: day(4, 17, 18) }, { path: 'shot', taken: day(4, 18, 18) }, { path: 'v', taken: day(8, 1), video: {} }, { path: 'other-year', taken: +new Date(2024, 4, 17) },
  ];
  const place = (p: { path: string }) => ({ a: 'London', b: 'Lisbon', c: 'Lisbon', d: 'Lisbon' } as Record<string, string>)[p.path];
  const r = recap(ps, 2025, { place, people: (p) => (p.path === 'c' || p.path === 'd' ? ['Alice'] : []), show: (p) => p.path !== 'shot' });
  it('counts the year only', () => {
    expect([r.photos, r.videos, r.days]).toEqual([7, 1, 5]);
    expect(r.months[4]).toBe(5);
    expect(r.topMonth).toBe(4);
    expect(r.streak).toBe(3); // 16, 17 and 18 May
  });
  it('finds the busiest day, the peak hour, places and people', () => {
    expect(new Date(r.day!.t).getDate()).toBe(17);
    expect(r.day!.n).toBe(3);
    expect(r.peakHour).toBe(18);
    expect(r.places.map((x) => [x.name, x.n])).toEqual([['Lisbon', 3], ['London', 1]]);
    expect(r.placeN).toBe(2);
    expect(r.people).toEqual([{ name: 'Alice', n: 2, path: 'd' }]);
  });
  it('keeps screenshots and videos off the cover', () => expect(r.cover).toEqual(['a', 'b', 'c', 'e', 'd']));
  it('names the part of the day', () => expect([6, 13, 19, 2].map(partOfDay)).toEqual(['morning', 'afternoon', 'evening', 'night']));
  it('leaves out cards it has no numbers for', () => {
    const none = recap(ps, 2025, { place: () => undefined, people: () => [], show: () => true });
    expect(cards(none, { things: [], trips: 0 }).map((c) => c.key)).toEqual(['cover', 'count', 'months', 'day', 'rhythm', 'end']);
    expect(cards(r, { things: [{ name: 'Food', n: 2, path: 'a' }, { name: 'Pets', n: 1, path: 'b' }], trips: 1, trip: { name: 'Lisbon', n: 3, paths: ['b'] } }).map((c) => c.key))
      .toEqual(['cover', 'count', 'months', 'day', 'places', 'trip', 'things', 'people', 'rhythm', 'end']);
  });
  it('tells the cards as a story: each lasts whole bars, and any second of it falls in one card', () => {
    const all = cards(r, { things: [], trips: 0 });
    expect(all.every((c) => Number.isInteger(c.bars) && c.bars > 0 && c.say)).toBe(true);
    expect(storyLength(all)).toBeCloseTo(all.reduce((s, c) => s + c.bars, 0) * BAR);
    expect(storyAt(all, 0)).toEqual({ i: 0, t: 0 });
    expect(storyAt(all, all[0].bars * BAR + 1)).toEqual({ i: 1, t: 1 }); // a second into the second card
    expect(storyAt(all, 1e6).i).toBe(all.length - 1); // past the end: still the last card
    expect(storyLength(cards(r, { things: [{ name: 'Food', n: 2, path: 'a' }, { name: 'Pets', n: 1, path: 'b' }], trips: 1, trip: { name: 'Lisbon', n: 3, paths: ['b'] } }))).toBeLessThan(60); // every card there is: still one Instagram story long
  });
});

describe('faces', () => {
  // the five points exactly where SFace wants them: nothing to turn
  const T = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041];
  it('finds the turn, scale and shift that lays a face on the template', () => {
    const [a, b, tx, ty] = alignment(T);
    expect([a, b, tx, ty].map((x) => +x.toFixed(6))).toEqual([1, 0, 0, 0]);
    // the same face twice as large, shifted, and turned a quarter: the fit undoes all three
    const moved = T.flatMap((_, i) => (i % 2 ? [] : [-2 * T[i + 1] + 300, 2 * T[i] + 50]));
    const m = alignment(moved);
    for (let k = 0; k < 5; k++) {
      expect(m[0] * moved[2 * k] - m[1] * moved[2 * k + 1] + m[2]).toBeCloseTo(T[2 * k], 4);
      expect(m[1] * moved[2 * k] + m[0] * moved[2 * k + 1] + m[3]).toBeCloseTo(T[2 * k + 1], 4);
    }
  });
  it('cuts the upright face out as planes of red, green and blue', () => {
    const w = 112, rgba = new Uint8ClampedArray(w * w * 4);
    for (let i = 0; i < w * w; i++) { rgba[i * 4] = i % w; rgba[i * 4 + 1] = (i / w) | 0; rgba[i * 4 + 2] = 7; }
    const out = upright(rgba, w, w, T);
    expect(out.length).toBe(3 * 112 * 112);
    expect([out[5 * 112 + 9], out[112 * 112 + 5 * 112 + 9], out[2 * 112 * 112 + 5 * 112 + 9]].map(Math.round)).toEqual([9, 5, 7]);
  });
  it('reads YuNet\'s grids and keeps one box per face', () => {
    const grid = (s: number, per: number) => ({ data: new Float32Array((DET / s) ** 2 * per) });
    const out: Record<string, { data: Float32Array }> = {};
    for (const s of [8, 16, 32]) { out[`cls_${s}`] = grid(s, 1); out[`obj_${s}`] = grid(s, 1); out[`bbox_${s}`] = grid(s, 4); out[`kps_${s}`] = grid(s, 10); }
    // a sure face centred in cell (column 10, row 5) of the 16-pixel grid, 4 cells wide; and a less sure one beside it
    for (const [cell, score] of [[5 * 40 + 10, 0.95], [5 * 40 + 11, 0.8]] as const) {
      out.cls_16.data[cell] = score; out.obj_16.data[cell] = score;
      out.bbox_16.data.set([0.5, 0.5, Math.log(4), Math.log(4)], cell * 4);
    }
    const dets = decodeYunet(out);
    expect(dets.length).toBe(1);
    expect([dets[0].x, dets[0].y, dets[0].w, dets[0].h].map(Math.round)).toEqual([136, 56, 64, 64]);
    expect(dets[0].score).toBeCloseTo(0.95, 5);
    expect(dets[0].pts.length).toBe(10);
  });
  it('plans the cut-out inside the photo', () => {
    const k = cropFor({ x: 0, y: 300, w: 64, h: 64, score: 1, pts: [10, 310, 50, 310, 30, 330, 15, 350, 45, 350] }, 0.16, 4000, 3000);
    expect([k.x, k.y, k.w, k.h]).toEqual([0, 1675, 600, 800]); // 800 wide around the face, cut off at the photo's left edge
    expect(Math.max(k.ow, k.oh)).toBe(320);
    expect(k.box.map((v) => +v.toFixed(3))).toEqual([0, 0.625, 0.1, 0.133]);
    expect(k.pts[0]).toBeCloseTo((10 / 0.16) * (k.ow / k.w), 3);
  });
  const face = (...xs: number[]): import('./types').Face => ({ box: [0, 0, 0, 0], score: 1, emb: v(...xs) });
  it('groups faces that agree, keeps apart those that do not', () => {
    let n = 0;
    const faces = [face(1, 0, 0), face(0.95, 0.1, 0), face(0, 1, 0), face(0.9, 0, 0.1), face(0, 0.9, 0.1), face(0, 0, 1)];
    const { people } = group(faces, [], () => `p${++n}`);
    expect(faces.map((f) => f.person)).toEqual(['p1', 'p1', 'p2', 'p1', 'p2', 'p3']);
    expect(people.map((p) => p.id)).toEqual(['p1', 'p2', 'p3']);
  });
  it('adds new faces to people already there, and leaves alone a face the user took out', () => {
    const old = [face(1, 0, 0), face(1, 0.05, 0)];
    old.forEach((f) => (f.person = 'alice'));
    const out = face(0.99, 0, 0.05);
    out.person = ''; // "not this person"
    const fresh = face(0.98, 0.1, 0);
    const { people } = group([...old, out, fresh], [{ id: 'alice', name: 'Alice' }], () => 'new');
    expect(fresh.person).toBe('alice');
    expect(out.person).toBe('');
    expect(people).toEqual([{ id: 'alice', name: 'Alice' }]);
  });
  it('merges a group into the person it turns out to be, but never two the user named', () => {
    const a = [face(1, 0, 0), face(1, 0.02, 0)], b = [face(0.97, 0.2, 0), face(0.97, 0.22, 0)];
    a.forEach((f) => (f.person = 'a'));
    b.forEach((f) => (f.person = 'b'));
    const merged = group([...a, ...b], [{ id: 'a', name: 'Alice' }, { id: 'b' }], () => 'x');
    expect(merged.merged.get('b')).toBe('a');
    expect(b[0].person).toBe('a');
    a.forEach((f) => (f.person = 'a'));
    b.forEach((f) => (f.person = 'b'));
    const twins = group([...a, ...b], [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Her twin' }], () => 'x');
    expect(twins.merged.size).toBe(0);
    expect(twins.people.length).toBe(2);
  });
  it('never merges two people the user said are different, nor whoever one of them becomes', () => {
    const a = [face(1, 0, 0), face(1, 0.02, 0), face(1, 0.01, 0)], b = [face(0.97, 0.2, 0), face(0.97, 0.22, 0)], c = [face(0.96, 0.24, 0)];
    const set = () => { a.forEach((f) => (f.person = 'a')); b.forEach((f) => (f.person = 'b')); c.forEach((f) => (f.person = 'c')); };
    set();
    const kept = group([...a, ...b], [{ id: 'a' }, { id: 'b' }], () => 'x', undefined, undefined, [pairKey('b', 'a')]);
    expect(kept.merged.size).toBe(0);
    expect(kept.apart).toEqual(['a|b']);
    // c is not b: a takes b in, and is then not c either, though a and c were never told apart
    set();
    const passed = group([...a, ...b, ...c], [{ id: 'a' }, { id: 'b' }, { id: 'c' }], () => 'x', undefined, undefined, ['b|c']);
    expect([...passed.merged]).toEqual([['b', 'a']]);
    expect(c[0].person).toBe('c');
    expect(passed.apart).toEqual(['a|c']);
  });
  it('asks about two people who are close but not close enough, once', () => {
    const a = [face(1, 0, 0), face(1, 0.02, 0), face(1, 0.01, 0)], near = face(0.5, 0.86, 0), far = face(0, 0, 1);
    a.forEach((f) => (f.person = 'a'));
    near.person = 'n';
    far.person = 'f';
    const faces = [...a, near, far], people = [{ id: 'a', name: 'Alice' }, { id: 'n' }, { id: 'f' }];
    expect(maybeSame(faces, people, new Set(['a'])).map((p) => pairKey(p.a, p.b))).toEqual(['a|n']);
    expect(maybeSame(faces, people, new Set(['a']), ['a|n'])).toEqual([]);          // the user said no
    expect(maybeSame(faces, people, new Set(['f']))).toEqual([]);                   // nobody is near f
    expect(maybeSame(faces, [{ id: 'a', name: 'Alice' }, { id: 'n', name: 'Nora' }], new Set(['a', 'n']))).toEqual([]); // two names: two people
  });
  it('keeps faces out of the portable index', async () => {
    const photo = { path: 'a.jpg', name: 'a.jpg', size: 1, mtime: 1, w: 1, h: 1, taken: 1, thumb: new Blob(['x']), emb: v(1, 0), faces: [face(1, 0)], fv: 1 };
    const back = (await decodeIndex(encodeIndex([photo])))!.photos[0];
    expect('faces' in back || 'fv' in back).toBe(false);
  });
});

describe('mosaic', () => {
  /** Lays the places out on a board of cells: [overlaps, cells outside, holes above the last band]. */
  const check = (wide: boolean[], slots: number, hero: boolean, end: boolean) => {
    const at = mosaic(wide, slots, hero, end), rows = Math.max(...at.map((a) => a.y + a.h)), cell = new Int16Array(slots * rows).fill(-1);
    let overlap = 0, out = 0, holes = 0;
    at.forEach((a, i) => { for (let y = a.y; y < a.y + a.h; y++) for (let x = a.x; x < a.x + a.w; x++) { if (x >= slots) out++; else if (cell[y * slots + x] >= 0) overlap++; else cell[y * slots + x] = i; } });
    for (let y = 0; y < rows - 2; y++) for (let x = 0; x < slots; x++) if (cell[y * slots + x] < 0) holes++;
    return { at, overlap, out, holes };
  };
  it('places every photo once, inside the grid, and leaves no hole above the last band, whatever the mix', () => {
    let seed = 5;
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) | 0; return (seed >>> 0) / 2 ** 32; };
    for (const slots of [2, 3, 4, 5, 6, 8, 12, 16]) for (const share of [0, 0.1, 0.5, 0.9, 1]) for (const hero of [false, true]) for (const n of [1, 2, 3, 5, 9, 40, 200]) {
      const wide = Array.from({ length: n }, () => rnd() < share);
      const all = check(wide, slots, hero, true), part = check(wide, slots, hero, false);
      const what = `${slots} slots, ${share} wide, hero ${hero}, ${n} photos`;
      expect([all.at.filter(Boolean).length, all.overlap, all.out, part.overlap, part.out], what).toEqual([n, 0, 0, 0, 0]);
      if (n >= 40) expect(all.holes, what).toBe(0);
    }
  });
  it('keeps the three tiles: upright, big, and small ones stacked in pairs; the best match is the large one', () => {
    const sizes = (wide: boolean[], hero = false) => mosaic(wide, 4, hero).map((a) => `${a.w}x${a.h}`);
    expect(sizes([false, false, false, false])).toEqual(['1x2', '1x2', '1x2', '1x2']);
    const wides = sizes(Array(40).fill(true));
    expect(new Set(wides)).toEqual(new Set(['2x2', '1x1']));          // big, and small
    expect(wides.filter((s) => s === '1x1').length % 2).toBe(0);     // small ones come in pairs
    expect(sizes(Array(12).fill(true), true)[0]).toBe('3x3');        // a wide best match: 9 x 6 cells
    expect(sizes([false, ...Array(12).fill(true)], true)[0]).toBe('2x4'); // an upright one: two bands high
  });
  it('ends tidily: the last photos stand side by side at full height, wide ones big', () => {
    expect(mosaic([true, true], 4).map((a) => [a.x, a.y, a.w, a.h])).toEqual([[0, 0, 2, 2], [2, 0, 2, 2]]);
    expect(mosaic([true, false, true], 6).map((a) => [a.x, a.w, a.h])).toEqual([[0, 2, 2], [2, 1, 2], [3, 2, 2]]);
    // a year of one photo, of three: a single band each, nothing stacked
    for (const n of [1, 2, 3]) expect(mosaic(Array(n).fill(true), 8).every((a) => a.y === 0 && a.h === 2)).toBe(true);
  });
  it('lays sections out one after another, each from its own first band', () => {
    const wide = [true, true, false, true, true, true, false, false, true];
    const { at, parts } = sections(wide, 4, false, true, [0, 3, 8]);
    expect(parts.map((p) => p.from)).toEqual([0, 3, 8]);
    expect(at.map((a) => a.s)).toEqual([0, 0, 0, 1, 1, 1, 1, 1, 2]);
    for (const k of [0, 1, 2]) expect(Math.min(...at.filter((a) => a.s === k).map((a) => a.y))).toBe(0); // each starts at its top
    expect(parts.every((p) => p.height >= 2)).toBe(true);
    // while more photos are to come, the last section has no height yet: it is still growing
    expect(sections(wide, 4, false, false, [0, 3, 8]).parts.map((p) => p.height > 0)).toEqual([true, true, false]);
  });
  it('does not move photos already placed when more are drawn', () => {
    const wide = Array.from({ length: 300 }, (_, i) => i % 3 !== 1 || i % 7 === 0);
    const some = mosaic(wide.slice(0, 120), 4, false, false), all = mosaic(wide, 4, false, true);
    expect(some.slice(0, 100)).toEqual(all.slice(0, 100));
  });
});

describe('counts', () => {
  it('names videos apart from photos', () => {
    const v = { video: {} }, p = {};
    expect(mediaN([p, p])).toBe('2 photos');
    expect(mediaN([p, v])).toBe('1 photo and 1 video');
    expect(mediaN([v, v, undefined])).toBe('1 photo and 2 videos'); // a path no longer indexed counts as a photo
    expect(mediaN([v])).toBe('1 video');
    expect(mediaN([])).toBe('0 photos');
  });
});

describe('composer framing', () => {
  it('fills the frame, moves within the spare room, and zooms', async () => {
    const { fit } = await import('./composer');
    // a 2:1 photo in a square frame: as tall as the frame, its spare width split evenly when centred
    expect(fit(200, 100, 100, 100, { x: 0.5, y: 0.5, z: 1 })).toEqual([-50, 0, 200, 100]);
    expect(fit(200, 100, 100, 100, { x: 0, y: 0.5, z: 1 }).map((v) => v + 0)).toEqual([0, 0, 200, 100]); // its left edge on the frame's
    expect(fit(200, 100, 100, 100, { x: 1, y: 0.5, z: 1 })).toEqual([-100, 0, 200, 100]); // its right edge on the frame's
    expect(fit(200, 100, 100, 100, { x: 0.5, y: 0.5, z: 2 })).toEqual([-150, -50, 400, 200]); // twice as large, still centred
  });
});

describe('search by file name and camera', () => {
  const ps = [
    { name: 'IMG_4001.JPG', camera: 'Canon EOS R6' }, { name: 'IMG_4001.CR2', camera: 'Canon EOS R6' }, { name: 'IMG_40012.JPG' },
    { name: 'sunset_beach.jpg', camera: 'Apple iPhone 15' }, { name: 'dog.png' }, { name: 'DSC_0042.ARW', camera: 'Sony ILCE-7M4' },
  ];
  const names = (t: string) => byFile(ps, t).map((p) => p.name);
  it('finds a file by its name, a RAW and its JPEG alike, but not a longer number', () => {
    expect(names('IMG_4001')).toEqual(['IMG_4001.JPG', 'IMG_4001.CR2']);
    expect(names('img 4001')).toEqual(['IMG_4001.JPG', 'IMG_4001.CR2']);
    expect(names('dsc 0042')).toEqual(['DSC_0042.ARW']);
    expect(names('sunset beach')).toEqual(['sunset_beach.jpg']); // the whole name
  });
  it('finds a camera by maker or model, and leaves ordinary words to look-alike search', () => {
    expect(names('canon')).toEqual(['IMG_4001.JPG', 'IMG_4001.CR2']);
    expect(names('iphone 15')).toEqual(['sunset_beach.jpg']);
    expect(names('apple')).toEqual([]); // a fruit, too
    expect(names('beach')).toEqual([]); // part of a name without a digit: not a file search
    expect(names('dog in the park')).toEqual([]);
    expect(names('a')).toEqual([]);
  });
});

