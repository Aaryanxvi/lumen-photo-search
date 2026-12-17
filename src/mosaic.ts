// Where each photo goes in the mosaic. The browser's own packing (grid-auto-flow: dense) left holes wherever a tile
// had no neighbour of the right size, so every tile is placed here instead, and each band is filled from edge to edge.
//
// Units: a slot is 3 grid columns wide; a band is 4 grid rows high, and y counts half bands (2 rows). Three tiles:
//   upright  1 slot  × 1 band   (3 × 4 cells, 3:4)   an upright or square photo
//   big      2 slots × 1 band   (6 × 4 cells, 3:2)   a wide photo
//   small    1 slot  × ½ band   (3 × 2 cells, 3:2)   a wide photo, always one above another: two fill a slot
// A band is filled left to right in the list's order. Whether a wide photo is big or small is fixed by its place in
// the list (so it does not change as more photos are drawn), unless only one slot is left, where it must be small.
// A photo that does not fit where its turn comes (a wide one with no second wide photo near to share its slot) waits
// for the next band, and the nearest photo that does fit is brought forward: the order shifts by a few photos at most.
// Only the last band of the list can be left short.

export interface Place { x: number; y: number; w: number; h: number } // slots across, half bands down

const LOOK = 12; // how far ahead a photo may be brought forward from

/**
 * Places `wide.length` photos (true: wider than tall) in a mosaic `slots` wide.
 * `hero`: the first photo is the best match and gets the large tile. `end`: these are all the photos there are
 * (false while more of the list is still to be drawn: a photo then waits for a partner that may yet come).
 */
export function mosaic(wide: boolean[], slots: number, hero = false, end = true): Place[] {
  const n = wide.length, at: Place[] = new Array(n), used = new Uint8Array(n);
  let first = 0; // every photo before this one is placed
  let left = n; // photos not placed yet
  const put = (i: number, x: number, y: number, w: number, h: number) => { at[i] = { x, y, w, h }; used[i] = 1; left--; while (first < n && used[first]) first++; };
  /** The next photo not placed yet that is wide (or upright), from `from` on, within reach. */
  const next = (isWide: boolean, from: number) => { for (let j = Math.max(from, first); j < Math.min(n, first + LOOK); j++) if (!used[j] && wide[j] === isWide) return j; return -1; };
  // about three wide photos in five are big; which ones depends only on their place in the list
  const big = (i: number) => (Math.imul(i + 1, 2654435761) >>> 0) % 5 < 3;

  let y = 0;
  /** Fills one band (or what is left of it beside the large tile): `s` slots from slot `x`. */
  const band = (x: number, s: number) => {
    // The last photos of the list, when they all fit in this band at their widest: each wide one is big. A tidy end,
    // with no pair of small ones stacked beside an empty stretch, and as little of the band left empty as can be.
    if (end && left <= s) {
      let need = 0;
      for (let j = first; j < n; j++) if (!used[j]) need += wide[j] ? 2 : 1;
      if (need <= s) { for (let j = first; j < n; j++) if (!used[j]) { const w = wide[j] ? 2 : 1; put(j, x, y, w, 2); x += w; } return; }
    }
    while (s > 0 && first < n) {
      const i = first;
      if (!wide[i]) { put(i, x, y, 1, 2); x++; s--; continue; }
      const mate = next(true, i + 1);
      if (s >= 2 && (big(i) || mate < 0)) { put(i, x, y, 2, 2); x += 2; s -= 2; continue; }
      if (mate >= 0) { put(i, x, y, 1, 1); put(mate, x, y + 1, 1, 1); x++; s--; continue; }
      // one slot left and no second wide photo to share it: an upright one takes it, and this photo opens the next band
      const up = next(false, i + 1);
      if (up >= 0) { put(up, x, y, 1, 2); x++; s--; continue; }
      // nothing fits: at the very end it fills the slot (cut to 3:4); before that it waits, small, for photos still to come
      put(i, x, y, 1, end ? 2 : 1);
      x++; s--;
    }
  };

  if (hero && n) {
    if (!wide[0] || slots < 3) {
      // an upright best match: two slots wide and two bands high, the bands carrying on beside it
      const w = Math.min(2, slots);
      put(0, 0, 0, w, wide[0] ? 2 : 4);
      for (let b = 0; b < (wide[0] ? 1 : 2); b++) { band(w, slots - w); y += 2; }
    } else {
      // a wide best match: three slots wide and a band and a half high (9 × 6 cells, 3:2); beside it columns of
      // three half bands, each an upright photo over a small one or three small ones
      put(0, 0, 0, 3, 3);
      for (let x = 3; x < slots; x++) {
        let last = -1;
        for (let need = 3, cy = 0; need > 0 && first < n; ) {
          const i = need >= 2 && !wide[first] ? first : next(true, first);
          // no small photo for the last half band: the tile above grows into it (cut a little more) sooner than leave a hole
          if (i < 0) { if (last >= 0) at[last].h += need; break; }
          const h = wide[i] ? 1 : 2;
          put(i, x, cy, 1, h);
          last = i; cy += h; need -= h;
        }
      }
      y = 3;
    }
  }
  while (first < n) { band(0, slots); y += 2; }
  return at;
}

/**
 * The mosaic in sections (the years of a list in date order): each begins on a band of its own, under a heading.
 * `starts` are the indices where a section begins (the first is 0). Returns each photo's place, with y counted
 * within its section, and for each section where it begins and how many half bands it takes (0 for the last while
 * more photos are still to be drawn: it is still growing).
 */
export function sections(wide: boolean[], slots: number, hero: boolean, end: boolean, starts: number[]): { at: (Place & { s: number })[]; parts: { from: number; height: number }[] } {
  const at: (Place & { s: number })[] = [], parts: { from: number; height: number }[] = [];
  starts.forEach((from, k) => {
    const last = k === starts.length - 1, to = last ? wide.length : starts[k + 1];
    const places = mosaic(wide.slice(from, to), slots, hero && k === 0, !last || end);
    for (const p of places) at.push({ ...p, s: k });
    parts.push({ from, height: last && !end ? 0 : Math.max(0, ...places.map((p) => p.y + p.h)) });
  });
  return { at, parts };
}
