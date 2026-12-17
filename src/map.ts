// Offline map of places: Natural Earth land outlines (public domain, via world-atlas), drawn as SVG on the device.
// Nothing is fetched from a map service. The view fits the places, so a London-and-Lisbon library shows Europe.
import type { Topology } from 'topojson-specification';
import { photosN } from './util';

export interface MapPoint { lat: number; lon: number; n: number; label: string; onClick: () => void }

let land: Promise<number[][][]> | undefined;
/** Land outlines as rings of [lon, lat], loaded once (~55 KB). */
const loadLand = () =>
  (land ??= Promise.all([import('world-atlas/land-110m.json'), import('topojson-client')]).then(([topo, tj]) => {
    const t = (topo.default ?? topo) as unknown as Topology;
    const g = tj.feature(t, t.objects.land) as unknown as GeoJSON.FeatureCollection;
    const rings: number[][][] = [];
    for (const f of g.features) {
      const geom = f.geometry as GeoJSON.MultiPolygon | GeoJSON.Polygon;
      const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
      for (const poly of polys) for (const ring of poly) {
        // continuous longitudes, so a ring across the date line (Russia, Fiji) does not draw a line across the whole map
        let off = 0, prev = ring[0][0];
        const r = ring.map(([lo, la]) => { const d = lo + off - prev; off -= 360 * Math.round(d / 360); prev = lo + off; return [prev, la]; });
        const shift = -360 * Math.round(r.reduce((t, x) => t + x[0], 0) / r.length / 360); // and the ring's middle back on the map
        rings.push(r.map(([lo, la]) => [lo + shift, la]));
      }
    }
    return rings;
  }));

/** The view box around the points: padded, at least ~12° wide, and never wider than the world. */
export function fit(points: { lat: number; lon: number }[], aspect: number) {
  const lats = points.map((p) => p.lat), lons = points.map((p) => p.lon);
  let [w, s, e, n] = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
  const midLat = (s + n) / 2, k = Math.cos((midLat * Math.PI) / 180) || 1; // longitude shrinks away from the equator
  let width = Math.max((e - w) * k * 1.35, 12), height = Math.max((n - s) * 1.35, 8);
  if (width / height > aspect) height = width / aspect; else width = height * aspect;
  width = Math.min(width, 360 * k); height = Math.min(height, 170);
  const cx = ((w + e) / 2) * k, cy = -(s + n) / 2;
  return { k, x: cx - width / 2, y: cy - height / 2, width, height };
}

export async function drawMap(el: HTMLElement, points: MapPoint[]) {
  if (!points.length) { el.hidden = true; return; }
  el.hidden = false;
  const rings = await loadLand();
  const aspect = Math.max(1.4, el.clientWidth / Math.max(1, el.clientHeight || 280));
  const v = fit(points, aspect);
  const px = (lon: number, lat: number) => `${(lon * v.k).toFixed(2)},${(-lat).toFixed(2)}`;
  const path = rings.map((r) => `M${r.map(([lo, la]) => px(lo, la)).join('L')}Z`).join('');
  // one CSS pixel in map units, so the lights are the globe's size (they drift a little if the map is resized later)
  const fill = Math.max(el.clientWidth / v.width, (el.clientHeight || 280) / v.height), px1 = el.clientWidth ? 1 / fill : v.width / 600;
  const max = Math.max(...points.map((p) => p.n));
  const ns = 'http://www.w3.org/2000/svg';
  const node = (tag: string, attrs: Record<string, string | number> = {}, text?: string) => {
    const n = document.createElementNS(ns, tag);
    for (const [k, x] of Object.entries(attrs)) n.setAttribute(k, String(x));
    if (text) n.textContent = text;
    return n;
  };
  const svg = node('svg', { viewBox: `${v.x} ${v.y} ${v.width} ${v.height}`, preserveAspectRatio: 'xMidYMid slice' });
  // the same lights as on the globe: a warm glow, a bright core, and a name on a hairline once chosen (or focused)
  svg.innerHTML = '<defs><radialGradient id="map-glow"><stop offset="0" stop-color="#FFB46E" stop-opacity=".5"/><stop offset=".45" stop-color="#FF702C" stop-opacity=".14"/><stop offset="1" stop-color="#FF5A1E" stop-opacity="0"/></radialGradient></defs>';
  svg.append(node('path', { d: path, class: 'map-land' }));
  const names: (() => void)[] = [];
  let chosen: Element | undefined;
  for (const p of [...points].sort((a, b) => b.n - a.n)) {
    const [x, y] = px(p.lon, p.lat).split(',').map(Number), k = Math.sqrt(p.n / max), L = px1 * 22, fs = px1 * 13.5;
    const g = node('g', { class: 'map-dot', tabindex: 0, role: 'button', 'aria-label': `${p.label}: ${photosN(p.n)}` });
    const line = node('path'), text = node('text', { 'font-size': fs, 'stroke-width': px1 * 3 });
    const t1 = node('tspan', {}, p.label), t2 = node('tspan', { class: 'n', 'font-size': px1 * 12 }, photosN(p.n));
    text.append(t1, t2);
    const name = node('g', { class: 'map-name' });
    name.append(line, text);
    g.append(
      node('circle', { class: 'map-halo', cx: x, cy: y, r: px1 * (8 + 17 * k), fill: 'url(#map-glow)' }),
      node('circle', { class: 'map-core', cx: x, cy: y, r: px1 * (1.75 + 1.75 * k) }),
      node('circle', { class: 'map-ring', cx: x, cy: y, r: px1 * 11 }),
      name,
    );
    // a click names the place, and a click on the named place opens its photos. Keyboard focus already shows the name, so Enter opens them
    g.addEventListener('click', () => { if (chosen === g) return p.onClick(); chosen?.classList.remove('named'); (chosen = g).classList.add('named'); });
    g.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter' || (e as KeyboardEvent).key === ' ') { e.preventDefault(); p.onClick(); } });
    svg.append(g);
    // placed once the text can be measured: up and to the right, or the other way where the map ends
    names.push(() => {
      const w = Math.max((t1 as SVGTextContentElement).getComputedTextLength(), (t2 as SVGTextContentElement).getComputedTextLength()) || p.label.length * fs * 0.55;
      const sx = x + L + w + px1 * 8 > v.x + v.width ? -1 : 1, sy = y - L - fs * 2.6 < v.y ? 1 : -1, tx = x + sx * (L + px1 * 2);
      const y1 = sy < 0 ? y - L - px1 * 5 - fs * 1.15 : y + L + fs * 1.05;
      line.setAttribute('d', `M${x} ${y}l${sx * L} ${sy * L}h${sx * (w + px1 * 4)}`);
      text.setAttribute('text-anchor', sx < 0 ? 'end' : 'start');
      t1.setAttribute('x', String(tx)); t1.setAttribute('y', String(y1));
      t2.setAttribute('x', String(tx)); t2.setAttribute('y', String(y1 + fs * 1.15));
    });
  }
  el.replaceChildren(svg);
  names.forEach((f) => f());
}
