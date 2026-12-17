export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const el = (tag: string, text?: string | null, cls?: string) => {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
export const fmt = (n: number) => n.toLocaleString('en-GB');
export const photosN = (n: number) => `${fmt(n)} photo${n === 1 ? '' : 's'}`;
export const videosN = (n: number) => `${fmt(n)} video${n === 1 ? '' : 's'}`;
/** A list counted as what it holds: "1,150 photos and 51 videos", "51 videos", "1,201 photos". */
export const mediaN = (items: ({ video?: unknown } | undefined)[]) => {
  const v = items.filter((p) => p?.video).length, n = items.length - v;
  return v ? (n ? `${photosN(n)} and ${videosN(v)}` : videosN(v)) : photosN(n);
};
export const longDate = (d: Date | number) =>
  new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
export const shortDate = (d: Date | number) =>
  new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** "9 Aug 2024", "9–11 Aug 2024", "28 Jul – 3 Aug 2024" or "Dec 2023 – Aug 2024". */
export function dateRange(a: number, b: number) {
  const [x, y] = [new Date(Math.min(a, b)), new Date(Math.max(a, b))];
  const mon = (d: Date) => d.toLocaleDateString('en-GB', { month: 'short' });
  if (x.toDateString() === y.toDateString()) return shortDate(x);
  if (x.getFullYear() !== y.getFullYear()) return `${mon(x)} ${x.getFullYear()} – ${mon(y)} ${y.getFullYear()}`;
  if (x.getMonth() === y.getMonth()) return `${x.getDate()}–${y.getDate()} ${mon(y)} ${y.getFullYear()}`;
  return `${x.getDate()} ${mon(x)} – ${y.getDate()} ${mon(y)} ${y.getFullYear()}`;
}

export const coords = (lat: number, lon: number) =>
  `${Math.abs(lat).toFixed(2)}° ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(2)}° ${lon >= 0 ? 'E' : 'W'}`;

export const bytes = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n > 0 ? `${Math.max(1, Math.round(n / 1e3))} KB` : '0 MB';

/** The computer's system, from what the browser reports (phones and tablets are 'other'). */
export type OS = 'windows' | 'mac' | 'linux' | 'other';
export const osOf = (ua: string): OS =>
  /Android|iPhone|iPad/i.test(ua) ? 'other' : /Windows/i.test(ua) ? 'windows' : /Mac/i.test(ua) ? 'mac' : /Linux|X11|CrOS|Chrome OS/i.test(ua) ? 'linux' : 'other';
export const os: OS = typeof navigator === 'undefined' ? 'other'
  : osOf((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.userAgent);

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export const toast = (text: string, ms = 3500) => {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
};

/** Whether this browser can draw 3D (the globe and 3D photos need WebGL 2). Checked once. */
let gl: boolean | undefined;
export const canWebGL = () => {
  try { return (gl ??= !!document.createElement('canvas').getContext('webgl2')); } catch { return (gl = false); }
};
