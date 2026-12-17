// Story and post composer. One layout function feeds both the live preview and the exported file.
import { download } from './folder';
import { $, dateRange, os } from './util';

export interface ComposerDeps {
  thumb(path: string): string;                       // object URL of the grid thumbnail
  original(path: string): Promise<Blob | undefined>; // a browser-readable copy of the original, when the folder is reachable
  taken(path: string): number;
  alt(path: string): string;
}

type Fmt = 'story' | 'post' | 'square';
type Tpl = 'single' | 'collage' | 'band' | 'carousel';
const FORMATS: Record<Fmt, [number, number]> = { story: [1080, 1920], post: [1080, 1350], square: [1080, 1080] };
const HINTS: Record<Tpl, string> = {
  single: 'Uses the first photo.',
  collage: 'Uses the first three photos.',
  band: 'Uses the first photo, with the caption below it.',
  carousel: 'One slide per photo.',
};

let D: ComposerDeps;
const C = { ids: [] as string[], fmt: 'story' as Fmt, tpl: 'single' as Tpl, slide: 0, at: 0 };
const cm = () => $<HTMLDialogElement>('composer');
const cap = () => $<HTMLTextAreaElement>('cm-cap');

export const autoCaption = (paths: string[]) => {
  const t = paths.map((p) => D.taken(p));
  return t.length ? dateRange(Math.min(...t), Math.max(...t)) : '';
};

// photo rectangles in output pixels: [photo index, x, y, width, height]; band = caption band height under the photo
const layout = (slide = C.slide) => {
  const [W, H] = FORMATS[C.fmt], n = C.ids.length, g = 12;
  if (C.tpl === 'collage' && n > 1) {
    const top = Math.round(H * (n > 2 ? 0.58 : 0.5)), y = top + g / 2, h = H - y, w = (W - g) / 2;
    const cells: number[][] = n > 2
      ? [[0, 0, 0, W, top - g / 2], [1, 0, y, w, h], [2, w + g, y, w, h]]
      : [[0, 0, 0, W, top - g / 2], [1, 0, y, W, h]];
    return { W, H, band: 0, cells };
  }
  const band = C.tpl === 'band' ? Math.round(H * 0.15) : 0;
  return { W, H, band, cells: [[C.tpl === 'carousel' ? slide : 0, 0, 0, W, H - band]] };
};
/*
 * Framing, per photo: where it sits in its frame (x and y, 0 to 1 across the room it has to move, 0.5 centred) and how
 * far it is zoomed in (z, 1 = just fills the frame, as before). The preview and the exported image use the same rule
 * (`fit`), so what is shared is what was arranged. Drag to move, wheel or pinch to zoom, double-click to reset.
 */
type Frame = { x: number; y: number; z: number };
const frames = new Map<string, Frame>();
const frameOf = (id: string): Frame => frames.get(id) ?? { x: 0.5, y: 0.5, z: 1 };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** The photo's rectangle inside a w × h frame (left, top, width, height), for a photo iw × ih framed as `f`. */
export const fit = (iw: number, ih: number, w: number, h: number, f: Frame) => {
  const s = Math.max(w / iw, h / ih) * f.z, dw = iw * s, dh = ih * s;
  return [(w - dw) * f.x, (h - dh) * f.y, dw, dh];
};
/** Places a preview photo in its frame (as shares of the frame, so it holds at any preview size). */
const place = (img: HTMLImageElement) => {
  if (!img.naturalWidth) return;
  const w = +img.dataset.w!, h = +img.dataset.h!, [l, t, dw, dh] = fit(img.naturalWidth, img.naturalHeight, w, h, frameOf(img.dataset.id!));
  Object.assign(img.style, { left: (l / w) * 100 + '%', top: (t / h) * 100 + '%', width: (dw / w) * 100 + '%', height: (dh / h) * 100 + '%' });
};

const line1 = () => cap().value.split('\n')[0].trim();
const placeWhen = () => { const [a, ...b] = line1().split(' · '); return [a, b.join(' · ')]; };
const onPhoto = () => $<HTMLInputElement>('cm-text').checked && C.tpl !== 'band';

const text = () => {
  const pv = $('pv'), band = pv.querySelector('.band'), ov = pv.querySelector('.ov');
  if (band) [band.children[0].textContent, band.children[1].textContent] = placeWhen();
  if (ov) ov.textContent = line1();
};

const draw = () => {
  const { W, H, band, cells } = layout(), pct = (v: number, of: number) => (v / of) * 100 + '%', pv = $('pv'), n = C.ids.length;
  pv.style.setProperty('--ar', String(W / H));
  pv.classList.toggle('car', C.tpl === 'carousel');
  pv.replaceChildren();
  for (const [i, x, y, w, h] of cells) {
    const cell = document.createElement('div'), img = new Image();
    cell.className = 'cell';
    Object.assign(cell.style, { left: pct(x, W), top: pct(y, H), width: pct(w, W), height: pct(h, H) });
    Object.assign(img.dataset, { id: C.ids[i], w: String(w), h: String(h) });
    img.onload = () => place(img);
    img.src = D.thumb(C.ids[i]);
    img.alt = D.alt(C.ids[i]);
    img.draggable = false;
    cell.append(img);
    pv.append(cell);
  }
  if (band) pv.insertAdjacentHTML('beforeend', `<div class="band" style="height:${pct(band, H)}"><span></span><small></small></div>`);
  else if (onPhoto()) pv.insertAdjacentHTML('beforeend', '<div class="ov"></div>');
  if (C.tpl === 'carousel')
    pv.insertAdjacentHTML('beforeend',
      `<div class="dots">${C.ids.map((_, i) => `<i${i === C.slide ? ' class="on"' : ''}></i>`).join('')}</div>` +
      '<button class="step" type="button" data-step="-1" aria-label="Previous slide">‹</button><button class="step" type="button" data-step="1" aria-label="Next slide">›</button>');
  text();
  cm().querySelectorAll<HTMLElement>('[data-fmt]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.fmt === C.fmt)));
  cm().querySelectorAll<HTMLButtonElement>('[data-tpl]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.tpl === C.tpl));
    b.disabled = n < 2 && (b.dataset.tpl === 'collage' || b.dataset.tpl === 'carousel');
  });
  $('cm-hint').textContent = `${HINTS[C.tpl]} Drag a photo to move it, scroll or pinch to zoom, double-click to reset.`;
  $('cm-title').textContent = C.fmt === 'story' ? 'Create story' : 'Create post';
  const strip = $('cm-strip');
  strip.replaceChildren(...C.ids.map((id, i) => {
    const b = document.createElement('button');
    Object.assign(b, { type: 'button', draggable: true });
    b.dataset.i = String(i);
    b.setAttribute('aria-pressed', String(i === C.at));
    b.setAttribute('aria-label', `Photo ${i + 1} of ${n}`);
    b.innerHTML = `<img src="${D.thumb(id)}" alt=""><i>${i + 1}</i>`;
    return b;
  }));
  $<HTMLButtonElement>('cm-left').disabled = C.at === 0;
  $<HTMLButtonElement>('cm-right').disabled = C.at === n - 1;
};

export const compose = (paths: string[], fmt: 'story' | 'post', caption?: string) => {
  C.ids = [...paths];
  frames.clear();
  $('cm-drag').hidden = true;
  Object.assign(C, { fmt, slide: 0, at: 0, tpl: paths.length > 3 ? 'carousel' : paths.length > 1 ? 'collage' : 'single' });
  cap().value = caption ?? autoCaption(paths);
  $('cm-say').textContent = '';
  draw();
  cm().showModal();
};

const move = (from: number, to: number) => {
  if (to < 0 || to >= C.ids.length || from === to) return;
  C.ids.splice(to, 0, C.ids.splice(from, 1)[0]);
  C.at = to;
  C.slide = 0;
};

/* ---------- export and share: rendered on a canvas, on this device, only when asked ---------- */
const bitmap = async (path: string) => {
  const f = await D.original(path).catch(() => undefined);
  return createImageBitmap(f ?? (await (await fetch(D.thumb(path))).blob()));
};
const toFile = (cv: HTMLCanvasElement, name: string) =>
  new Promise<File>((done) => cv.toBlob((b) => done(new File([b!], name, { type: 'image/jpeg' })), 'image/jpeg', 0.9));
/** A photo drawn in its frame as the preview shows it (moved and zoomed), cut to the frame. */
const framed = (x: CanvasRenderingContext2D, im: ImageBitmap, id: string, dx: number, dy: number, w: number, h: number) => {
  const [l, t, dw, dh] = fit(im.width, im.height, w, h, frameOf(id));
  x.save();
  x.beginPath();
  x.rect(dx, dy, w, h);
  x.clip();
  x.drawImage(im, dx + l, dy + t, dw, dh);
  x.restore();
};
const paint = async (slide: number) => {
  const { W, H, band, cells } = layout(slide);
  const cv = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const x = cv.getContext('2d')!, pad = W * 0.055, max = W - 2 * pad;
  x.fillStyle = '#FBF8F3';
  x.fillRect(0, 0, W, H);
  x.imageSmoothingQuality = 'high';
  for (const [i, ...r] of cells) { const im = await bitmap(C.ids[i]); framed(x, im, C.ids[i], r[0], r[1], r[2], r[3]); im.close(); }
  // ponytail: canvas squeezes a long caption to fit (maxWidth) where the preview truncates it; wrap both if captions get long
  if (band) {
    const [a, b] = placeWhen(), mid = H - band / 2;
    x.fillStyle = '#1E130C'; x.font = '600 50px Geist, sans-serif'; x.fillText(a, pad, mid + (b ? -6 : 17), max);
    x.fillStyle = '#7F6E5F'; x.font = '400 35px Geist, sans-serif'; x.fillText(b, pad, mid + 40, max);
  } else if (onPhoto() && line1()) {
    const top = H - W * 0.36, fade = x.createLinearGradient(0, top, 0, H);
    fade.addColorStop(0, 'rgba(11,8,6,0)');
    fade.addColorStop(1, 'rgba(11,8,6,.7)');
    x.fillStyle = fade;
    x.fillRect(0, top, W, H - top);
    x.fillStyle = '#FFF7F2'; x.font = '600 50px Geist, sans-serif'; x.fillText(line1(), pad, H - W * 0.075, max);
  }
  return toFile(cv, `lumen-${C.fmt}${C.tpl === 'carousel' ? '-' + (slide + 1) : ''}.jpg`);
};
const exportFiles = () => Promise.all(C.tpl === 'carousel' ? C.ids.map((_, i) => paint(i)) : [paint(0)]);

/*
 * Post to WhatsApp, Facebook or Instagram. A page cannot post for the user (that needs each company's API, a login
 * through Lumen and a server, which Lumen does not have), so it hands the finished image over the way a person would:
 * WhatsApp Web and Facebook take a pasted image, so it is copied and the site opened; Instagram's website takes no
 * paste, so the image waits here as a tile to drag into its upload box (in the desktop app the drag carries the real
 * files, every slide of a carousel). Sites open in a new tab (the desktop app: the default browser). Lumen itself
 * contacts none of them: nothing leaves the device until the user posts it there.
 */
const SITES = {
  whatsapp: { name: 'WhatsApp', url: 'https://web.whatsapp.com/', how: 'open a chat and press' },
  facebook: { name: 'Facebook', url: 'https://www.facebook.com/', how: 'click “What’s on your mind?” and press' },
  instagram: { name: 'Instagram', url: 'https://www.instagram.com/', how: '' },
} as const;
type Desk = { share(files: { name: string; bytes: ArrayBuffer }[]): Promise<string>; drag(id: string): void };
const desk = () => (window as unknown as { lumenDesktop?: Partial<Desk> }).lumenDesktop;
const toPng = async (f: File) => {
  const im = await createImageBitmap(f), cv = Object.assign(document.createElement('canvas'), { width: im.width, height: im.height });
  cv.getContext('2d')!.drawImage(im, 0, 0);
  im.close();
  return new Promise<Blob>((done) => cv.toBlob((b) => done(b!), 'image/png'));
};
const openSite = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');
let dragId = '', dragUrl = '';
async function postTo(site: keyof typeof SITES, say: (t: string) => void) {
  const s = SITES[site], slide = C.tpl === 'carousel' ? C.slide : 0, key = os === 'mac' ? '⌘ V' : 'Ctrl V';
  $('cm-drag').hidden = true;
  if (site !== 'instagram') {
    say('Preparing…');
    // the image is handed to the clipboard as a promise, so the copy keeps the click's permission while it is made
    try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': paint(slide).then(toPng) })]); }
    catch { say(`Couldn’t copy the image here. Use Download, then add it in ${s.name}.`); return; }
    const opened = openSite(s.url) || desk(); // the desktop app opens it in the default browser (and answers null)
    say(`Image copied${C.tpl === 'carousel' ? ` (slide ${slide + 1})` : ''}. ${opened ? '' : `Open ${s.url.replace('https://', '')} (the browser kept the new tab from opening), then `}In ${s.name}, ${s.how} ${key} to add it.`);
    return;
  }
  openSite(s.url);
  say('Preparing…');
  const files = C.tpl === 'carousel' ? await exportFiles() : [await paint(0)], d = desk();
  if (dragUrl) URL.revokeObjectURL(dragUrl);
  dragUrl = URL.createObjectURL(files[0]);
  $<HTMLImageElement>('cm-drag-img').src = dragUrl;
  dragId = d?.share ? await d.share(await Promise.all(files.map(async (f) => ({ name: f.name, bytes: await f.arrayBuffer() })))).catch(() => '') : '';
  const what = files.length > 1 && dragId ? `these ${files.length} images` : 'this image';
  $('cm-drag-say').textContent = `In Instagram, click Create (+), then drag ${what} into its window.${files.length > 1 && !dragId ? ' This drags the first slide; Download gives you all of them.' : ''}`;
  $('cm-drag').hidden = false;
  say('');
}

/** Hands files to the device's own share sheet; downloads them where sharing is unavailable. */
export const share = async (files: File[], caption: string) => {
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (!nav.canShare?.({ files })) { files.forEach((f) => download(f, f.name)); return 'Sharing is not available in this browser. Downloaded instead.'; }
  try { await navigator.share({ files, text: caption }); return 'Shared.'; }
  catch (e) {
    if ((e as Error).name === 'AbortError') return '';
    files.forEach((f) => download(f, f.name));
    return 'Sharing did not complete. Downloaded instead.';
  }
};

export function initComposer(deps: ComposerDeps) {
  D = deps;
  const say = (t: string) => ($('cm-say').textContent = t);
  cm().addEventListener('click', (e) => {
    const d = (e.target as Element).closest<HTMLElement>('button')?.dataset;
    if (!d) return;
    if (d.fmt) C.fmt = d.fmt as Fmt;
    else if (d.tpl) { C.tpl = d.tpl as Tpl; C.slide = 0; }
    else if (d.step) C.slide = (C.slide + +d.step + C.ids.length) % C.ids.length;
    else if (d.i) C.at = +d.i;
    else if (d.move) move(C.at, C.at + +d.move);
    else return;
    draw();
  });
  const strip = $('cm-strip');
  strip.addEventListener('dragstart', (e) => { const b = (e.target as Element).closest<HTMLElement>('[data-i]'); if (b) e.dataTransfer!.setData('text/plain', b.dataset.i!); });
  strip.addEventListener('dragover', (e) => e.preventDefault());
  strip.addEventListener('drop', (e) => {
    e.preventDefault();
    const b = (e.target as Element).closest<HTMLElement>('[data-i]');
    if (b) { move(+e.dataTransfer!.getData('text/plain'), +b.dataset.i!); draw(); }
  });
  // framing a photo in the preview: one finger or the mouse moves it, the wheel, a trackpad pinch or two fingers zoom
  const pv = $('pv'), down = new Map<number, { x: number; y: number }>();
  let gap = 0;
  const imgOf = (e: Event) => (e.target as Element).closest('.cell')?.querySelector('img') ?? undefined;
  const set = (img: HTMLImageElement, f: Frame) => { frames.set(img.dataset.id!, f); place(img); };
  const zoom = (img: HTMLImageElement, by: number) => { const f = frameOf(img.dataset.id!); set(img, { ...f, z: clamp(f.z * by, 1, 5) }); };
  pv.addEventListener('pointerdown', (e) => {
    const cell = (e.target as Element).closest<HTMLElement>('.cell');
    if (!cell) return;
    cell.setPointerCapture(e.pointerId);
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (down.size === 2) { const [a, b] = [...down.values()]; gap = Math.hypot(a.x - b.x, a.y - b.y); }
  });
  pv.addEventListener('pointermove', (e) => {
    const was = down.get(e.pointerId), img = imgOf(e);
    if (!was || !img?.naturalWidth) return;
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (down.size === 2) { // two fingers: zoom by how far apart they moved
      const [a, b] = [...down.values()], now = Math.hypot(a.x - b.x, a.y - b.y);
      if (gap) zoom(img, now / gap);
      gap = now;
      return;
    }
    const w = +img.dataset.w!, h = +img.dataset.h!, k = img.parentElement!.clientWidth / w, f = frameOf(img.dataset.id!);
    const [, , dw, dh] = fit(img.naturalWidth, img.naturalHeight, w, h, f);
    const dx = (e.clientX - was.x) / k, dy = (e.clientY - was.y) / k; // in the exported image's pixels
    set(img, { ...f, x: w - dw ? clamp(f.x + dx / (w - dw), 0, 1) : f.x, y: h - dh ? clamp(f.y + dy / (h - dh), 0, 1) : f.y });
  });
  const up = (e: PointerEvent) => { down.delete(e.pointerId); gap = 0; };
  pv.addEventListener('pointerup', up);
  pv.addEventListener('pointercancel', up);
  pv.addEventListener('wheel', (e) => { const img = imgOf(e); if (!img) return; e.preventDefault(); zoom(img, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002))); }, { passive: false });
  pv.addEventListener('dblclick', (e) => { const img = imgOf(e); if (img) { frames.delete(img.dataset.id!); place(img); } });
  cm().addEventListener('click', (e) => { const b = (e.target as Element).closest<HTMLElement>('[data-site]'); if (b) postTo(b.dataset.site as keyof typeof SITES, say); });
  // the desktop app drags the real files (written by the app), so any program or site takes them as a file
  $('cm-drag-img').addEventListener('dragstart', (e) => { const d = desk(); if (dragId && d?.drag) { e.preventDefault(); d.drag(dragId); } });
  cap().oninput = text;
  $('cm-text').onchange = draw;
  $('cm-share').onclick = async () => { say('Preparing…'); say(await share(await exportFiles(), cap().value)); };
  $('cm-save').onclick = async () => { (await exportFiles()).forEach((f) => download(f, f.name)); say('Downloaded.'); };
  $('cm-copy').onclick = () =>
    (navigator.clipboard ? navigator.clipboard.writeText(cap().value) : Promise.reject()).then(
      () => say('Caption copied.'), () => say('Copy is not available in this browser.'));
}
