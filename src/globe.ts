// The Places globe. Earth imagery is NASA Blue Marble and Black Marble (public domain), bundled with the app:
// nothing is fetched from a map service. This file, three.js and the textures load only when Insights is opened.
import { AdditiveBlending, BackSide, Mesh, PerspectiveCamera, Scene, ShaderMaterial, SphereGeometry, TextureLoader, Vector3, WebGLRenderer } from 'three';
import dayUrl from './assets/earth.webp';
import nightUrl from './assets/earth-night.webp';
import type { MapPoint } from './map';
import { facing, flight, flightMs, toVec, wrapLon, type View } from './math3d';
import { el, photosN } from './util';

const FOV = 35;
const CLOSE = 0.8; // zoomed in closer than this share of the whole-globe distance, the place in the middle is named
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const calm = matchMedia('(prefers-reduced-motion: reduce)');

const VERT = `
varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main(){
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.);
  vN = normalize(normalMatrix * normal);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;
// Daylight from the upper left of the view, city lights where it is dark, and a thin warm rim.
const EARTH = `
uniform sampler2D day; uniform sampler2D night;
varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main(){
  vec3 n = normalize(vN);
  vec3 c = texture2D(day, vUv).rgb;
  c = mix(vec3(dot(c, vec3(.3, .59, .11))), c, .82);
  float lit = smoothstep(-.25, .85, dot(n, normalize(vec3(-.5, .45, .74))));
  vec3 col = c * (.2 + 1.05 * lit) * vec3(1.05, .98, .9);
  vec3 nl = texture2D(night, vUv).rgb;
  col += vec3(1., .7, .4) * smoothstep(.22, .7, max(nl.r, nl.g)) * (1. - lit) * .85;
  col += vec3(1., .7, .5) * pow(1. - max(dot(n, normalize(vV)), 0.), 4.) * .16;
  gl_FragColor = vec4(col, 1.);
}`;
const AIR = `
varying vec3 vN; varying vec3 vV;
void main(){
  float a = pow(clamp(-dot(normalize(vN), normalize(vV)) / .42, 0., 1.), 2.6) * .2;
  gl_FragColor = vec4(1., .78, .62, a);
}`;

interface Globe { set(points: MapPoint[]): void }
let globe: Globe | undefined;

/** Draws the places on the globe inside `box`. Throws when WebGL is unavailable, and the caller falls back to the flat map. */
export function drawGlobe(box: HTMLElement, points: MapPoint[]) {
  if (!points.length) { box.hidden = true; return; }
  box.hidden = false;
  (globe ??= create(box)).set(points);
}

function create(box: HTMLElement): Globe {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true }); // throws without WebGL
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const camera = new PerspectiveCamera(FOV, 1, 0.05, 20), scene = new Scene();
  const load = new TextureLoader(), aniso = renderer.capabilities.getMaxAnisotropy();
  const tex = (url: string, done?: () => void) => { const t = load.load(url, () => { done?.(); dirty = true; }); t.anisotropy = aniso; return t; };
  scene.add(
    new Mesh(new SphereGeometry(1, 96, 64), new ShaderMaterial({
      vertexShader: VERT, fragmentShader: EARTH,
      uniforms: { day: { value: tex(dayUrl, () => box.classList.add('ready')) }, night: { value: tex(nightUrl) } },
    })),
    new Mesh(new SphereGeometry(1.1, 64, 48), new ShaderMaterial({ vertexShader: VERT, fragmentShader: AIR, side: BackSide, transparent: true, blending: AdditiveBlending, depthWrite: false })),
  );

  const dots = el('div', null, 'globe-dots'), nav = el('div', null, 'globe-nav');
  const btn = (text: string, label?: string) => { const b = el('button', text) as HTMLButtonElement; b.type = 'button'; if (label) b.setAttribute('aria-label', label); return b; };
  const prev = btn('‹', 'Previous place'), here = btn(''), next = btn('›', 'Next place');
  here.className = 'globe-at';
  nav.append(prev, here, next);
  box.classList.add('globe');
  box.replaceChildren(renderer.domElement, dots, nav);

  let pts: (MapPoint & { v: Vector3; b: HTMLButtonElement; w: number })[] = [];
  let at = 0, named = -1, dirty = true, seen = false, over = false, last = 0, W = 1, H = 1, fit = 4;
  const view: View = { lat: 20, lon: 0, dist: fit };
  let fly: { from: View; to: View; t0: number; ms: number } | undefined;
  const ptrs = new Map<number, { x: number; y: number }>();
  let moved = 0, gap = 0;

  const paintAt = () => {
    const p = pts[at];
    here.replaceChildren(el('span', p.label), el('small', ` · ${photosN(p.n)}`));
    pts.forEach((q, i) => q.b.classList.toggle('on', i === at));
    nav.hidden = false;
    prev.hidden = next.hidden = pts.length < 2;
  };
  /** Flies the camera to place i (jumps there when the system asks for reduced motion). */
  const flyTo = (i: number) => {
    at = (i + pts.length) % pts.length;
    const to = { lat: clamp(pts[at].lat, -80, 80), lon: pts[at].lon, dist: fit * 0.66 };
    if (calm.matches) { Object.assign(view, to); fly = undefined; }
    else fly = { from: { ...view }, to, t0: performance.now(), ms: flightMs(view, to) };
    dirty = true;
    paintAt();
  };
  prev.onclick = () => flyTo(at - 1);
  next.onclick = () => flyTo(at + 1);
  here.onclick = () => pts[at]?.onClick();

  const zoom = (k: number) => { view.dist = clamp(view.dist * k, fit * 0.45, fit * 1.1); fly = undefined; dirty = true; };
  box.addEventListener('pointerdown', (e) => {
    if ((e.target as Element).closest('.globe-nav')) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved = 0;
    if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; gap = Math.hypot(a.x - b.x, a.y - b.y); }
  });
  box.addEventListener('pointermove', (e) => {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (ptrs.size === 2) { // pinch
      const [a, b] = [...ptrs.values()], g = Math.hypot(a.x - b.x, a.y - b.y);
      if (g && gap) zoom(gap / g);
      gap = g;
      return;
    }
    moved += Math.abs(dx) + Math.abs(dy);
    if (moved < 4) return;
    if (!box.hasPointerCapture(e.pointerId)) { box.setPointerCapture(e.pointerId); box.classList.add('drag'); }
    // the point under the cursor stays under the cursor
    const deg = ((view.dist - 1) * 2 * Math.tan((FOV * Math.PI) / 360) / H) * (180 / Math.PI);
    view.lon = wrapLon(view.lon - (dx * deg) / Math.max(0.35, Math.cos((view.lat * Math.PI) / 180)));
    view.lat = clamp(view.lat + dy * deg, -85, 85);
    fly = undefined;
    dirty = true;
  });
  const up = (e: PointerEvent) => { ptrs.delete(e.pointerId); if (!ptrs.size) box.classList.remove('drag'); };
  box.addEventListener('pointerup', up);
  box.addEventListener('pointercancel', up);
  box.addEventListener('pointerenter', () => (over = true));
  box.addEventListener('pointerleave', () => (over = false));
  // A wheel gesture belongs to where it started: scrolling the page past the globe keeps scrolling the page.
  let pageWheel = -1e9;
  addEventListener('wheel', (e) => { if (!box.contains(e.target as Node)) pageWheel = e.timeStamp; }, { passive: true, capture: true });
  box.addEventListener('wheel', (e) => {
    if (e.timeStamp - pageWheel < 400) { pageWheel = e.timeStamp; return; }
    e.preventDefault();
    zoom(Math.exp(clamp(e.deltaY, -120, 120) * 0.0018));
  }, { passive: false });

  const resize = () => {
    W = box.clientWidth; H = box.clientHeight;
    if (!W || !H) return;
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    // the distance at which the whole globe, and its glow, fits the shorter side
    const was = fit;
    fit = 1.16 / Math.sin(Math.atan(Math.tan((FOV * Math.PI) / 360) * Math.min(1, W / H)));
    view.dist *= fit / was;
    dirty = true;
  };
  new ResizeObserver(resize).observe(box);

  // frames are drawn only while the globe is on screen, and only when something changed
  const tmp = new Vector3();
  let running = false;
  const tick = (t: number) => {
    if (!seen || document.hidden) { running = false; last = 0; return; }
    const dt = last ? Math.min(0.1, (t - last) / 1000) : 0;
    last = t;
    if (fly) {
      const k = (t - fly.t0) / fly.ms;
      Object.assign(view, flight(fly.from, fly.to, k));
      if (k >= 1) fly = undefined;
      dirty = true;
    } else if (!over && !ptrs.size && !calm.matches && !box.matches(':focus-within') && view.dist >= fit * CLOSE) {
      view.lon = wrapLon(view.lon + dt * 1.6); // idle: one turn in about four minutes
      dirty = true;
    }
    if (dirty && W && H) {
      dirty = false;
      const c = toVec(view.lat, view.lon).map((x) => x * view.dist);
      camera.position.set(c[0], c[1], c[2]);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      renderer.render(scene, camera);
      if (!pts[0]?.w) for (const p of pts) p.w = (p.b.lastChild as HTMLElement).offsetWidth; // the names' widths, read before any write: one layout
      let mid = -1, best = (Math.min(W, H) * 0.15) ** 2;
      pts.forEach((p, i) => {
        const d = p.v.x * c[0] + p.v.y * c[1] + p.v.z * c[2];
        const show = facing([p.v.x, p.v.y, p.v.z], c);
        p.b.style.visibility = show ? '' : 'hidden';
        if (!show) return;
        tmp.copy(p.v).project(camera);
        const x = (tmp.x + 1) / 2 * W, y = (1 - tmp.y) / 2 * H;
        p.b.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
        // the name sits above and to the right; to the left, or centred above, where that would leave the frame; below near the top
        const right = x + 30 + p.w < W - 6, left = x - 30 - p.w > 6;
        p.b.classList.toggle('flip', !right && left);
        p.b.classList.toggle('mid', !right && !left);
        p.b.classList.toggle('drop', y < 80);
        p.b.style.opacity = String(Math.min(1, (d - 1) * 5)); // fades out towards the horizon
        const m = (x - W / 2) ** 2 + (y - H / 2) ** 2;
        if (m < best) { best = m; mid = i; }
      });
      // Names stay hidden until asked for: zoomed in (by hand, or by flying to a place with the arrows or a click), the place in the middle is named
      const near = !fly && view.dist < fit * CLOSE ? mid : -1;
      if (near !== named) {
        pts[named]?.b.classList.remove('named');
        named = near;
        if (near >= 0) { pts[near].b.classList.add('named'); if (near !== at) { at = near; paintAt(); } }
      }
    }
    requestAnimationFrame(tick);
  };
  const start = () => { if (!running && seen && !document.hidden) { running = true; requestAnimationFrame(tick); } };
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; start(); }).observe(box);
  document.addEventListener('visibilitychange', start);

  return {
    set(points) {
      const max = Math.max(...points.map((p) => p.n)), first = !pts.length;
      // small dots are added last so they sit on top of big ones and stay clickable
      named = -1;
      pts = points.map((p, i) => {
        // a point of light, brighter and wider where there are more photos, named with a hairline once zoomed in on (or focused)
        const b = btn('');
        b.className = 'globe-dot';
        b.setAttribute('aria-label', `${p.label}: ${photosN(p.n)}`);
        b.style.setProperty('--k', Math.sqrt(p.n / max).toFixed(3));
        const name = el('span', null, 'globe-name');
        name.append(el('b', p.label), el('small', photosN(p.n)));
        b.append(el('i', null, 'globe-mark'), name);
        // a click flies to the place and names it; a click on the named place opens its photos.
        // Not at the end of a drag; keyboard clicks always count.
        b.onclick = (e) => { if (moved < 4 || !e.detail) { if (b.classList.contains('named')) p.onClick(); else flyTo(i); } };
        return { ...p, v: new Vector3(...toVec(p.lat, p.lon)), b, w: 0 };
      });
      dots.replaceChildren(...pts.map((p) => p.b));
      at = Math.min(at, pts.length - 1);
      // start above the most-photographed place, with the whole globe in view
      if (first) Object.assign(view, { lat: clamp(pts[0].lat, -80, 80), lon: pts[0].lon, dist: fit });
      paintAt();
      dirty = true;
    },
  };
}
