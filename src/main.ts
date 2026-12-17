/*!
 * Lumen, private photo search in the browser. Copyright 2026 Aaryanxvi.
 * Licensed under the Apache License, Version 2.0: see LICENSE and NOTICE.
 * Source: https://github.com/Aaryanxvi/lumen-photo-search
 */
import './styles.css';
import { compose, initComposer, share } from './composer';
import * as db from './db';
import {
  canPickFolder, canWrite, download, exportFolder, filesMap, folderTip, hasAccess, isVideo, needsConvert, moveFiles, pickDestination, pickFiles, pickFolder, readFileAt, removeFiles, walk, writeFileAt,
  type FolderHandle, type Opener,
} from './folder';
import { country, loadGazetteer, townName, type Gazetteer } from './geo';
import { ASK, FACE_V, group, maybeSame, oneEach, pairKey, type Person } from './faces';
import { INDEX_NAME, MODEL_ID, decodeIndex, encodeIndex } from './indexfile';
import { sections } from './mosaic';
import { calendar, collections, duplicates, fixCollections, freeable, level, places, spread, trips, weekHour, type CollFix, type Trip } from './insights';
import { drawMap, type MapPoint } from './map';
import { BIG_FRAME, frameTimes, toJpeg, videoFrames, withoutLocation } from './media';
import { OCR_VERSION, readText } from './ocr';
import { BAR, cards, drawStory, recap, storyAt, storyLength, type Card, type Format, type Named } from './recap';
import type { Music } from './recapav';
import { SHARP, bestFrame, byFile, chance, closest, cosAt, cutoffAbove, dot, hasPhrase, inDates, joinTexts, parseQuery, rank, results, score as similarity, textFrame, type Query } from './search';
import { play, setSound, soundOn } from './sounds';
import { hasPerson, readSidecar, withSidecar } from './takeout';
import type { Album, Face, Folder, IndexItem, Photo, Sidecar, WorkerIn, WorkerOut } from './types';
import { $, bytes, canWebGL, coords, dateRange, el, fmt, longDate, mediaN, os, photosN, shortDate, toast, videosN } from './util';

/* ---------------- state ---------------- */
let photos: Photo[] = [];
const byPath = new Map<string, Photo>();
let albums: Album[] = [];
let folders: Folder[] = [];
const reachable = new Set<string>();       // folders whose files can be opened right now
const openers = new Map<string, Opener>(); // path -> original file, while its folder is reachable
const urls = new Map<string, string>();

// a photo's path is "<folder id>/<path inside the folder>"
const fid = (path: string) => path.slice(0, path.indexOf('/'));
const rel = (path: string) => path.slice(path.indexOf('/') + 1);
const folderOf = (path: string) => folders.find((f) => f.id === fid(path));
const newId = () => `f${crypto.randomUUID().replace(/-/g, '').slice(0, 6)}`;
const saveFolders = () => db.setMeta('folders', folders);

const thumb = (path: string) => {
  let u = urls.get(path);
  if (!u) { const p = byPath.get(path); u = p ? URL.createObjectURL(p.thumb) : ''; urls.set(path, u); }
  return u;
};
const original = async (path: string) => { const o = openers.get(path); return o ? o() : undefined; };
/** A browser-readable image of the original (HEIC, TIFF and RAW photos are converted), or undefined for videos and unreachable folders. */
const convertCache = new Map<string, Promise<Blob>>();
const viewable = async (path: string): Promise<Blob | undefined> => {
  const p = byPath.get(path);
  if (!p || p.video) return undefined;
  const f = await original(path).catch(() => undefined);
  if (!f) return undefined;
  if (!needsConvert(f.name)) return f;
  let c = convertCache.get(path);
  if (!c) convertCache.set(path, (c = toJpeg(f)));
  return c.catch(() => undefined);
};

/* place names, looked up on the device from the bundled town list */
let gaz: Gazetteer | undefined;
loadGazetteer().then((g) => { gaz = g; placeCache.clear(); insightsDirty = true; if (currentView === 'insights') renderInsights(); });
const placeCache = new Map<string, string | null>();
const placeAt = (lat: number, lon: number) => (gaz ? townName(gaz, lat, lon)?.name : undefined);
/** Town name for a photo, or undefined without location data (or before the town list has loaded). */
const placeOf = (p: Photo) => {
  if (p.lat == null || p.lon == null || !gaz) return undefined;
  let v = placeCache.get(p.path);
  if (v === undefined) { v = placeAt(p.lat, p.lon) ?? null; placeCache.set(p.path, v); }
  return v ?? undefined;
};
const placeLabel = (lat: number, lon: number) => {
  const t = gaz && townName(gaz, lat, lon);
  return t ? `${t.name}, ${country(t.country)}` : coords(lat, lon);
};
/** Recognises one of the user's own places in a query ("in Lisbon"). */
const isPlace = (s: string) => {
  for (const p of photos) { const n = placeOf(p); if (n && n.toLowerCase() === s) return n; }
  return undefined;
};
/** Recognises someone named in the user's photos, by whole name or its first words ("alice" for "Alice Smith"). */
const isPerson = (s: string) => {
  if (s) for (const n of (everyone ??= new Set(photos.flatMap(peopleOf)))) {
    const l = n.toLowerCase();
    if (l === s || l.startsWith(`${s} `)) return n.slice(0, s.length);
  }
  return undefined;
};
/** Who is in a photo: the names in its Google Takeout file, and the names the user gave the people whose faces are in it. */
const faceNames = new Map<string, string[]>(); // photo path -> named people among its faces (indexPeople keeps it)
let everyone: Set<string> | undefined;         // every name in the library; worked out when next needed
const peopleOf = (p: Photo): string[] => {
  const f = faceNames.get(p.path);
  return f ? [...new Set([...(p.people ?? []), ...f])] : p.people ?? [];
};
const readQuery = (q: string) => parseQuery(q, Date.now(), isPlace, isPerson);
/** Whether a photo passes the date, place and people filters read from a query. */
const passes = (pq: Query, p: Photo) =>
  inDates(pq, p.taken) && (!pq.place || placeOf(p) === pq.place) && (!pq.people.length || pq.people.every((w) => hasPerson(peopleOf(p), w.toLowerCase())));
const setPhotos = (ps: Photo[]) => {
  photos = ps;
  byPath.clear();
  for (const p of ps) byPath.set(p.path, p);
  insightsDirty = true;
  everyone = undefined;
};
const addPhoto = (p: Photo) => {
  const old = byPath.get(p.path);
  if (old) { photos[photos.indexOf(old)] = p; const u = urls.get(p.path); if (u) { URL.revokeObjectURL(u); urls.delete(p.path); } }
  else photos.push(p);
  byPath.set(p.path, p);
  insightsDirty = true;
  everyone = undefined;
};

/* ---------------- the desktop app's bridge (electron/preload.cjs); undefined on the website ---------------- */
interface Desktop {
  set(s: { sync: boolean; sound: boolean }): void;                  // whether to keep running in the background for sync; whether quick search may click
  gesture(): Promise<void>;                                         // runs __lumenGesture as if the user had clicked
  locate(list: { rel: string; size: number }[]): Promise<string[]>; // where photos of one folder are on disk ('' if unknown)
  trash(list: { rel: string; size: number }[]): Promise<boolean[]>; // moves photos of one folder to the Recycle Bin or Trash
  mcp(on?: boolean): Promise<{ on: boolean; url: string; exe: string; bridge: string; locked?: boolean }>; // the server for AI assistants; locked: it needs Lumen Pro
  quick(on?: boolean, key?: string): Promise<{ on: boolean; ok: boolean; key: string; refused?: boolean; locked?: boolean }>;
  pro(what?: 'trial' | 'activate' | 'release' | 'refresh', key?: string, email?: string): Promise<ProState>; // Lumen Pro: its state, after doing what was asked
  share(files: { name: string; bytes: ArrayBuffer }[]): Promise<string>; // finished images for a drag out of the composer; an id
  drag(id: string): void;                                           // starts dragging them, as files, out of the window // quick search; ok: the app has its key; key: one the user chose ('' for Lumen's own)
}
/** Lumen Pro on this computer, as the desktop app reports it. Times are seconds since 1970. */
interface ProState {
  available: boolean;                       // false: this copy of Lumen was built without Pro
  unready?: '' | 'notyet' | 'nohardware';   // Pro is not on sale yet; this computer has no ID a licence could go by
  pro?: boolean;                            // on right now
  kind?: '' | 'licence' | 'trial';          // what it is on by
  until?: number;                           // when the licence's last check runs out (Pro works offline until then)
  trial?: number;                           // when the free trial ends or ended; 0: never started
  key?: string;                             // the licence key kept on this computer
  checked?: number;                         // when the licence server last answered
  note?: string;                            // why a licence is not on here: released, elsewhere, disputed, reversed, revoked, clock
  contacted?: boolean;                      // whether anything was ever sent to the licence server (for the privacy panel)
  host?: string; buy?: string; support?: string;
  problem?: { code: string; free_on?: number; moved?: number }; // why what was just asked for did not happen
}
let proState: ProState | undefined;
const desktop = (window as unknown as { lumenDesktop?: Desktop }).lumenDesktop;
/** Runs `fn` as if the user had just clicked (the desktop app vouches for its own page), to ask for a permission without one. */
const vouched = async (fn: () => Promise<unknown>) => { Object.assign(window, { __lumenGesture: fn }); await desktop!.gesture().catch(() => {}); };

/* ---------------- worker ---------------- */
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const send = (m: WorkerIn) => worker.postMessage(m);
let nextId = 0;
const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
/** Sends the worker a question and resolves with its answer. */
const ask = <T>(m: { type: 'text'; texts: string[]; model?: 'multi' | 'sharp' } | { type: 'images'; images: Blob[]; model?: 'clip' | 'sharp' } | { type: 'faces'; images: Blob[] }) =>
  new Promise<T>((res, rej) => { const id = ++nextId; pending.set(id, { res, rej }); send({ ...m, id }); });
const embed = (texts: string[], model?: 'multi' | 'sharp') => ask<Float32Array[]>({ type: 'text', texts, model });
const embedThumbs = (images: Blob[], model?: 'clip' | 'sharp') => ask<Float32Array[]>({ type: 'images', images, model });

/** Plain-language versions of what can go wrong. */
const friendly = (m: string) =>
  m === 'storage-full' ? 'Your browser’s storage is full. Free up some disk space, then open Lumen again to finish.'
  : /fetch|network|download|Failed to|ERR_/i.test(m) ? 'Couldn’t download the search model. Check your internet connection, then try again. It’s only needed once.'
  : `Something went wrong: ${m}`;

const job = { total: 0, done: 0, skipped: 0, t0: 0, foreground: false, recent: 0, gpu: false, auto: false }; // auto: started by automatic sync
worker.onmessage = (e: MessageEvent<WorkerOut>) => {
  const m = e.data;
  if (m.type === 'model') return modelProgress(m.loaded, m.total, m.which);
  if (m.type === 'device') { job.gpu = m.gpu; return; }
  if (m.type === 'net') { m.entries.forEach((x) => noteNet(x.url, x.size)); return; }
  if (m.type === 'photo') { addPhoto(m.photo); job.done++; return progress(m.photo); }
  if (m.type === 'skip') { job.skipped++; job.done++; return progress(); }
  if (m.type === 'done') return job.done >= job.total && finish();
  if (m.type === 'embs') { pending.get(m.id)?.res(m.embs); pending.delete(m.id); return; }
  if (m.type === 'faces') { pending.get(m.id)?.res(m.faces); pending.delete(m.id); return; }
  if (m.type === 'error') {
    downloads.clear(); // a failed download must not keep the status line showing (the others report again on their next step)
    if (m.id != null) { pending.get(m.id)?.rej(new Error(friendly(m.message))); pending.delete(m.id); return; }
    toast(friendly(m.message));
    const fg = job.foreground;
    job.total = 0;
    $('bg-idx').hidden = true;
    if (fg) { setState(photos.length ? 'ready' : 'empty'); if (photos.length) runMode({ kind: 'library' }); }
  }
};

/* ---------------- states and views ---------------- */
type State = 'empty' | 'indexing' | 'ready';
const body = document.body.dataset;
// the desktop app (electron/main.mjs): Lumen's own title bar, and no website-only parts
if (navigator.userAgent.includes('Electron')) {
  document.documentElement.classList.add('desktop');
  $('keep-open').textContent = 'Keep Lumen open. You can start searching as soon as the first photos are ready.';
}
const setState = (s: State) => { body.state = s; if (s !== 'ready') body.view = currentView = 'search'; updateCounts(); paintReconnect(); };
/** The logo's blades close and reopen like a camera shutter (CSS does the motion; reduced motion turns it off). */
const shutter = () => {
  const h = document.documentElement;
  h.classList.remove('shutter');
  void h.offsetWidth; // restart the animation
  h.classList.add('shutter');
  setTimeout(() => h.classList.remove('shutter'), 850);
};
document.documentElement.classList.add('boot');
setTimeout(() => document.documentElement.classList.remove('boot'), 1500);
document.querySelector('.nav .brand')?.addEventListener('mouseenter', shutter);

/** Runs a DOM update as a smooth cross-fade where the browser supports view transitions and motion is welcome. */
const calm = matchMedia('(prefers-reduced-motion: reduce)');
type VT = { ready: Promise<void>; finished: Promise<void> };
let transition: VT | undefined;
const smooth = (update: () => void) => {
  const d = document as Document & { startViewTransition?: (cb: () => void) => VT };
  // one transition at a time: starting a second would cancel the first and log an error
  if (!d.startViewTransition || calm.matches || document.hidden || transition) return update();
  const t = (transition = d.startViewTransition(update));
  t.ready.catch(() => {});
  t.finished.catch(() => {}).finally(() => { if (transition === t) transition = undefined; });
};
// the view changes at once (so code that runs right after sees it); only the visual swap waits for the transition
let currentView = body.view;
/** `at`: a part of the new view to open it at, instead of its top. */
const setView = (v: 'search' | 'insights', at?: HTMLElement) => {
  if (currentView === v) return;
  currentView = v;
  select(false);
  smooth(() => {
    body.view = v;
    document.querySelectorAll<HTMLElement>('.seg a').forEach((a) => a.classList.toggle('on', a.dataset.view === v));
    if (at) at.scrollIntoView({ behavior: 'instant' }); else scrollTo({ top: 0, behavior: 'instant' });
  });
  saveLast();
  if (v === 'insights') return renderInsights();
};
const updateCounts = () => {
  $('nav-stat').textContent = `${fmt(photos.length)} indexed`;
  $('lede').textContent = `Describe the photo you need. Lumen searches ${mediaN(photos)} on this device.`;
};

// which version this is, in the settings menu (with the help link): a buyer and a bug report need it
declare const __LUMEN_VERSION__: string;
$('m-ver').textContent = `Lumen ${__LUMEN_VERSION__}`;

/* ---------------- phones: folders cannot be opened there, so say so instead of failing quietly ---------------- */
const isPhone = !canPickFolder && matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
if (isPhone) { body.device = 'phone'; $('phone-note').hidden = false; $('share-link').hidden = !navigator.share; }
// the phone's own share sheet: mail, notes, AirDrop, a message to yourself
$('share-link').onclick = () => navigator.share({ title: document.title, url: location.href }).catch(() => { /* closed without sharing */ });
$('copy-link').onclick = () =>
  navigator.clipboard?.writeText(location.href).then(() => toast('Link copied. Open it on your computer.'), () => toast(location.href));

/* ---------------- opening folders ---------------- */
/** The first time only: a small diagram before the browser's own permission prompt. Resolves false if the user cancels. */
function explainPrompt() {
  try { if (localStorage.getItem('lumen-why') === 'seen') return Promise.resolve(true); } catch { /* storage blocked */ }
  const d = $<HTMLDialogElement>('why');
  $('why-tip').textContent = folderTip(os);
  // only Chrome and Edge ask for "View files"; Firefox asks whether to upload the files, Safari asks nothing
  if (!canPickFolder) $('why-ask').textContent = 'If your browser asks to upload the files, say yes: nothing is sent.';
  d.returnValue = '';
  d.showModal();
  return new Promise<boolean>((res) => d.addEventListener('close', () => {
    const go = d.returnValue === 'go';
    if (go) try { localStorage.setItem('lumen-why', 'seen'); } catch { /* storage blocked */ }
    res(go);
  }, { once: true }));
}

/** Adds a folder to the library: the one given (dragged onto the page), else the one the user picks in the folder window. */
async function addFolder(dropped?: FolderHandle) {
  if (isPhone) return toast('Lumen works on a computer. Open this page in Chrome or Edge on your laptop or desktop.');
  if (!dropped && !(await explainPrompt())) return;
  let f: Folder, map: Map<string, Opener>, again: Folder | undefined;
  if (!dropped) toast(folderTip(os), 9000); // the system's folder window hides or greys out the photos: say it's normal
  if (canPickFolder) {
    let d: FolderHandle;
    if (dropped) d = dropped;
    else try { d = await pickFolder(); } catch { return; } // cancelled
    // a folder already in the library is checked again, not refused: after a first try that failed (no network for the
    // model) refusing it left no way on but "Clear everything"
    for (const x of folders) if (x.handle && (await x.handle.isSameEntry(d))) { again = x; break; }
    if (!job.total) foIdx(`Looking for photos in “${d.name}”…`);
    try { map = await walk(d); } catch { return toast(`Couldn’t read “${d.name}”. Check that it’s still connected, then try again.`); }
    finally { if (!job.total) foIdx(); }
    if (again) again.handle = d; // the handle just given carries the permission
    f = again ?? { id: newId(), name: d.name, handle: d };
  } else {
    const r = await pickFiles();
    if (!r.map.size) return;
    map = r.map;
    // in browsers without folder access, opening the same folder again reconnects it instead of adding a copy
    f = folders.find((x) => !x.handle && x.name === r.name) ?? { id: newId(), name: r.name };
  }
  if (!map.size) return toast('No photos or videos found in that folder.');
  const first = !photos.length;
  if (!folders.includes(f)) folders.push(f);
  await saveFolders(); // also keeps the handle just given to a folder picked again
  // the desktop app notes where a folder is on disk when the page asks to write to it (it answers without a prompt):
  // that is how it can later put a photo in the Recycle Bin, or tell an assistant where a file is
  if (desktop && f.handle) await vouched(() => canWrite(f.handle as FolderHandle, true).catch(() => false));
  if (f.handle) await loadSavedIndex(f, map);
  await sync(f, map, first);
  if (!first) toast(again ? `“${f.name}” is already in your library. Lumen checked it, and indexes anything new in the background.` : `Added “${f.name}”. New photos are indexed in the background.`);
  insightsDirty = true;
  if (currentView === 'insights') renderInsights();
}

/**
 * Reconnects a folder whose permission was granted (or that was just granted). `add`: whether to index its new photos
 * (not when automatic sync is off). Resolves with the number of new or changed photos, or -1 if the folder is away.
 */
async function connect(f: Folder, add = true) {
  try {
    const n = await sync(f, await walk(f.handle as FolderHandle), false, add);
    if (!add && n) toast(`${photosN(n)} new in “${f.name}”. Automatic sync is off: choose Check now under Insights → Folders to index ${n === 1 ? 'it' : 'them'}.`, 8000);
    return n;
  } catch { toast(`“${f.name}” isn’t available. If it’s on a drive, plug it in and try again.`); return -1; }
}

/* ---------------- automatic sync: photos added to a folder are indexed by themselves ---------------- */
// On by default (localStorage `lumen-sync`). A folder is checked when Lumen opens, when the user comes back to it (the
// tab or window is shown again; at most once a minute) and, where the browser can watch a folder (FileSystemObserver:
// Chrome, Edge and the desktop app), a few seconds after its files change, also while Lumen is in the background.
// Only new or changed files are indexed: sync() compares each file's size and date with the index.
let syncOn = true;
try { syncOn = localStorage.getItem('lumen-sync') !== 'off'; } catch { /* storage blocked */ }
type Watcher = { observe(h: FileSystemHandle, o?: { recursive?: boolean }): Promise<void>; disconnect(): void };
type Change = { relativePathComponents?: string[] };
const FolderWatcher = (globalThis as unknown as { FileSystemObserver?: new (cb: (records: Change[]) => void) => Watcher }).FileSystemObserver;
const watchers = new Map<string, Watcher>();
const soon = new Map<string, number>();   // folder id -> the timer of its next check
const stale = new Set<string>();          // folders that changed while another check or indexing was running
let scanning = false, lastCheck = 0;
let booted = false; // start-up done: folders reconnected and synced (the desktop app waits for this before a hidden page may close)

/** Checks one folder for new photos, quietly: a folder that is away, or that lost its permission, is left as it is. */
async function rescan(f: Folder) {
  if (!syncOn || !f.handle || !folders.includes(f)) return;
  if (scanning || job.total) { stale.add(f.id); return; } // looked at again when that is done (finish, or below)
  scanning = true;
  try {
    if (!(await hasAccess(f.handle as FolderHandle))) return;
    const map = await walk(f.handle as FolderHandle);
    // a drive that was unplugged can read as an empty folder: that must not empty the index
    if (!map.size && photos.some((p) => fid(p.path) === f.id)) return;
    await sync(f, map, false, true, true);
  } catch { /* not readable right now */ }
  finally { scanning = false; againIfStale(); }
}
const later = (f: Folder, ms = 4000) => { clearTimeout(soon.get(f.id)); soon.set(f.id, window.setTimeout(() => rescan(f), ms)); };
function againIfStale() {
  if (scanning || job.total) return;
  for (const f of folders) if (stale.delete(f.id)) later(f, 500);
}
/** Watches a folder for changes, where the browser can. Copying many files in ends with one check, 4 s after the last change. */
function watch(f: Folder) {
  if (!FolderWatcher || !syncOn || !f.handle || watchers.has(f.id)) return;
  const w = new FolderWatcher((records) => {
    // Lumen's own index file (a dot-file, like everything the folder walk skips) changing is not news
    if (!records.every((r) => r.relativePathComponents?.at(-1)?.startsWith('.'))) later(f);
  });
  watchers.set(f.id, w);
  w.observe(f.handle, { recursive: true }).catch(() => watchers.delete(f.id)); // can't be watched: checked on return instead
}
const unwatch = (id?: string) => { for (const [k, w] of watchers) if (!id || k === id) { w.disconnect(); watchers.delete(k); } };
/** Checks every folder, at most once a minute (coming back to the tab, or the timer for folders that can't be watched). */
async function checkFolders(only?: (f: Folder) => boolean) {
  if (!syncOn || Date.now() - lastCheck < 60_000) return;
  lastCheck = Date.now();
  for (const f of folders.filter(only ?? (() => true))) await rescan(f);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkFolders(); });
addEventListener('focus', () => checkFolders());
setInterval(() => checkFolders((f) => !watchers.has(f.id)), 5 * 60_000);
/** Turns automatic sync on or off (the settings menu, or the line under the folder list). */
function setSync(on: boolean) {
  syncOn = on;
  try { localStorage.setItem('lumen-sync', on ? 'on' : 'off'); } catch { /* storage blocked */ }
  paintModes();
  renderFolders();
  desktop?.set({ sync: on, sound: soundOn() });
  if (!on) { play('pop'); unwatch(); for (const t of soon.values()) clearTimeout(t); soon.clear(); stale.clear(); }
  toast(on ? 'Automatic sync is on. Photos you add to your folders are indexed by themselves.' : 'Automatic sync is off. New photos wait until you choose Check now.');
  if (on) { for (const f of folders) if (reachable.has(f.id)) watch(f); lastCheck = 0; checkFolders(); }
}

/**
 * Bring the index in line with a folder: drop removed files, index new or changed ones (unless `add` is false: then
 * they are only counted). `auto`: a check Lumen made by itself. Resolves with the number of new or changed files.
 */
async function sync(f: Folder, relMap: Map<string, Opener>, foreground: boolean, add = true, auto = false) {
  const prefix = `${f.id}/`;
  for (const k of [...openers.keys()]) if (k.startsWith(prefix)) openers.delete(k);
  for (const [r, o] of relMap) openers.set(prefix + r, o);
  waiting.push(...near); // tiles drawn before the folder was read can have their originals now
  pump();
  reachable.add(f.id);
  watch(f);
  paintReconnect();
  const gone = photos.filter((p) => p.path.startsWith(prefix) && !relMap.has(rel(p.path))).map((p) => p.path);
  if (gone.length) { await db.deletePhotos(gone); setPhotos(photos.filter((p) => !gone.includes(p.path))); }
  const todo: { path: string; file: File; side?: Sidecar }[] = [];
  // a Google Takeout export: each photo's .json file gives its people, and its date and place when the photo has none
  const sideOf = async (o: Opener) => { try { return o.side && readSidecar(await (await o.side()).text()); } catch { return undefined; } };
  let late = 0; // photos indexed before their Takeout file was read (an older Lumen, or the files arrived later)
  for (const [r, open] of relMap) {
    const path = prefix + r, old = byPath.get(path);
    try {
      const file = await open();
      // a video with fewer stills than today's rule gives it (indexed before the cap went from 12 to 60) is indexed again
      const thin = !!old?.video && old.video.times.length < frameTimes(old.video.duration).length;
      if (!old || thin || old.size !== file.size || old.mtime !== file.lastModified) todo.push({ path, file, side: await sideOf(open) });
      else if (!old.people) {
        const s = await sideOf(open);
        if (!s) continue;
        const p = withSidecar(old, s);
        await db.putPhoto(p);
        addPhoto(p);
        placeCache.delete(path);
        late++;
      }
    } catch { /* unreadable: skip */ }
  }
  if (late) { fillYears(); if (mode.kind === 'library' && body.state === 'ready') runMode(mode); }
  if (gone.length && auto) { updateCounts(); fillYears(); if (mode.kind === 'library' && body.state === 'ready') runMode(mode); }
  if (!add && !unfinished) { updateCounts(); return todo.length; }
  if (!todo.length) {
    if (unfinished && !job.total) { unfinished = false; db.setMeta('unfinished', false).catch(() => {}); paintReconnect(); } // nothing was left
    if (foreground) { setState('ready'); runMode({ kind: 'library' }); }
    updateCounts();
    return 0;
  }
  startJob(todo.length, foreground, auto);
  const special = (x: { file: File }) => isVideo(x.file.name) || needsConvert(x.file.name);
  const plain = todo.filter((x) => !special(x));
  for (let i = 0; i < plain.length; i += 25) send({ type: 'index', items: plain.slice(i, i + 25) });
  // videos, and photos the browser can't show (HEIC, TIFF, RAW), are decoded here first (the page can play video; the worker cannot)
  for (const x of todo.filter(special)) {
    await untilResumed();
    try {
      const item: IndexItem = { ...x };
      if (isVideo(x.file.name)) item.frames = await videoFrames(x.file);
      else item.decoded = await toJpeg(x.file);
      send({ type: 'index', items: [item] });
    } catch { job.skipped++; job.done++; progress(); }
  }
  return todo.length;
}

function startJob(n: number, foreground: boolean, auto = false) {
  unfinished = true;
  db.setMeta('unfinished', true).catch(() => {}); // cleared by finish(); still set if the tab closes first
  if (job.total) { job.total += n; job.foreground ||= foreground; job.auto &&= auto; return; }
  Object.assign(job, { total: n, done: 0, skipped: 0, t0: performance.now(), foreground, recent: 0, auto });
  if (foreground) {
    setState('indexing');
    $('idx-h').textContent = 'Preparing the search model';
    $('idx-n').textContent = 'Starting';
    $('idx-eta').textContent = ' ';
    $('idx-go').hidden = true;
    $('idx-thumbs').replaceChildren(...Array.from({ length: 16 }, () => el('i')));
  } else paintBg();
}

/* pause and resume (the worker waits between batches; videos and HEIC photos wait here) */
let paused = false;
let resumers: (() => void)[] = [];
const untilResumed = () => (paused ? new Promise<void>((r) => resumers.push(r)) : Promise.resolve());
function setPaused(on: boolean) {
  paused = on;
  send({ type: 'pause', on });
  if (!on) { resumers.forEach((r) => r()); resumers = []; }
  $('idx-pause').textContent = $('bg-pause').textContent = on ? 'Resume' : 'Pause';
  paintBg();
}
$('idx-pause').onclick = () => setPaused(!paused);
$('bg-pause').onclick = () => setPaused(!paused);
/** Search what is ready while the rest indexes in the background. */
$('idx-go').onclick = () => { job.foreground = false; setState('ready'); fillYears(); runMode({ kind: 'library' }); paintBg(); };

const paintBg = () => {
  const show = !!job.total && !job.foreground;
  $('bg-idx').hidden = !show;
  $('bg-pause').hidden = !show; // pause applies to indexing only
  if (show) $('bg-txt').textContent = paused ? `Paused · ${fmt(job.done)} of ${fmt(job.total)}` : `Indexing ${fmt(job.done)} of ${fmt(job.total)}`;
  foIdx(show ? `${paused ? 'Paused' : 'Indexing'}: ${fmt(job.done)} of ${photosN(job.total)}` : undefined, show ? job.done / job.total : undefined);
};
/** The bar in the Folders panel: a share once indexing runs; no share while a folder is still being looked through; hidden with no text. */
function foIdx(text?: string, frac?: number) {
  $('fo-idx').hidden = !text;
  if (!text) return;
  $('fo-idx-txt').textContent = text;
  const track = $('fo-idx-track');
  if (frac == null) { track.removeAttribute('aria-valuenow'); return; }
  track.setAttribute('aria-valuenow', String(Math.floor(frac * 100)));
  $('fo-idx-bar').style.width = `${frac * 100}%`;
}

// background model downloads in progress, by model: several can run at once (the text model, the language model,
// sharper search), and they share one status line instead of taking turns on it
const downloads = new Map<string, [number, number]>();
let searchWaits = false; // a search is waiting for its results (and maybe for a model)
const downloadLabel = (which: string) =>
  which === 'multi' || which === 'clip' ? 'Downloading the language model' : which === 'sharp' ? 'Downloading sharper search' : which === 'faces' ? 'Downloading the face model' : 'Preparing search';
function modelProgress(loaded: number, total: number, which: 'vision' | 'text' | 'multi' | 'clip' | 'sharp' | 'faces') {
  const p = total ? loaded / total : 0;
  if (which !== 'vision' || !job.foreground) {
    if (p >= 1) downloads.delete(which); else downloads.set(which, [loaded, total]);
    if (!downloads.size) { if (!job.total) $('bg-idx').hidden = true; return; }
    let l = 0, t = 0;
    for (const [a, b] of downloads.values()) { l += a; t += b; }
    const labels = new Set([...downloads.keys()].map(downloadLabel));
    $('bg-idx').hidden = false;
    $('bg-pause').hidden = true;
    $('bg-txt').textContent = `${labels.size === 1 ? [...labels][0] : `Downloading ${labels.size} models`} · ${Math.floor((l / t) * 100)}%`;
    // a search waiting on the download says so where the user is looking, not only in the header (scrolled away)
    if (searchWaits) $('res-h').textContent = `Searching… getting search ready, ${Math.floor((l / t) * 100)}% (a one-time download of ${Math.round(t / 1e6)} MB)`;
    return;
  }
  if (job.done) return;
  $('idx-pct').textContent = `${Math.floor(p * 100)}%`;
  $('idx-bar').style.width = `${p * 100}%`;
  $('idx-n').textContent = `Downloading the search model · ${Math.round(loaded / 1e6)} of ${Math.round(total / 1e6)} MB`;
  $('idx-eta').textContent = 'One-time download, kept by your browser';
}

function progress(p?: Photo) {
  const { done, total } = job;
  if (!job.foreground) { paintBg(); updateCounts(); if (done >= total) finish(); return; } // the count in the header grows as photos arrive
  if (done === 1) {
    $('idx-h').textContent = 'Indexing your photos';
    job.t0 = performance.now(); // time the indexing, not the model download
    // the search model's text half downloads now, while photos index, not at the first search (that looked frozen for a minute)
    embed(['a photo']).catch(() => { /* the first search will try again, and say why if it fails */ });
  }
  const frac = done / total, pct = Math.floor(frac * 100);
  $('idx-pct').textContent = `${pct}%`;
  $('idx-bar').style.width = `${frac * 100}%`;
  $('idx-track').setAttribute('aria-valuenow', String(pct));
  $('idx-n').innerHTML = `<b>${fmt(done)}</b> of ${fmt(total)} indexed`;
  const per = (performance.now() - job.t0) / Math.max(1, done - 1), min = Math.round(((total - done) * per) / 6e4);
  const eta = done < 3 ? 'Estimating time remaining' : min >= 1 ? `About ${min} minute${min > 1 ? 's' : ''} remaining` : 'Less than a minute remaining';
  $('idx-eta').textContent = `${eta} · ${job.gpu ? 'using the graphics card' : 'using the processor'}`;
  // big folders: start searching once there is something to search
  $('idx-go').hidden = !(total > 40 && done >= 24);
  if (p) {
    const slot = $('idx-thumbs').children[job.recent++ % 16] as HTMLElement;
    const img = new Image();
    img.src = thumb(p.path);
    img.alt = '';
    slot.replaceChildren(img);
    slot.classList.remove('in');
    requestAnimationFrame(() => slot.classList.add('in'));
  }
  if (done >= total) finish();
}

function finish() {
  if (!job.total) return;
  const { skipped, foreground, auto, done } = job;
  job.total = 0;
  unfinished = false;
  db.setMeta('unfinished', false).catch(() => {});
  paintReconnect();
  paintBg();
  updateCounts();
  fillYears();
  if (foreground) { setState('ready'); runMode({ kind: 'library' }); }
  else if (mode.kind === 'library') runMode(mode);
  if (skipped) toast(`Skipped ${photosN(skipped)} that couldn’t be read.`);
  else if (auto && done) toast(`Automatic sync: ${photosN(done)} added from your folders.`);
  againIfStale(); // folders that changed while this ran
  if (foreground) play('chime'); // a folder the user opened and watched; background syncs stay silent
  insightsDirty = true;
  if (currentView === 'insights') renderInsights();
  autoSaveIndex();
  readTextInPhotos();
  sharpen().catch(() => {});
  findFaces();
  keepData();
}

/**
 * Asks the browser to keep Lumen's data (the index and albums) even when the disk runs low, instead of clearing it as a
 * cache. Chrome and Edge decide by themselves (installed or often-used sites get it); Firefox asks once.
 */
const keepData = () => navigator.storage?.persisted?.().then((kept) => kept || navigator.storage.persist()).catch(() => {});

/* ---------------- search model: upgrading older libraries, and CLIP for other languages ---------------- */
// SigLIP embeddings have 768 numbers; photos indexed by the earlier model (CLIP, 512) wait for one, and search skips them until then.
const DIMS = 768;
const searchable = (ps: Photo[]) => ps.filter((p) => p.emb.length === DIMS);
let upgrading = false;
/**
 * Re-embeds photos indexed by an earlier model, in the background, from their stored thumbnails (the same picture
 * indexing embeds). The old CLIP embedding is kept: search in other languages uses it. A video's frames need the
 * original file, so they are dropped and the video is indexed again the next time its folder is open.
 */
async function upgradeIndex() {
  const old = photos.filter((p) => p.emb.length !== DIMS);
  if (upgrading || !old.length) return;
  upgrading = true;
  try {
    for (let i = 0; i < old.length; i += 16) {
      if (!job.total) { $('bg-idx').hidden = false; $('bg-pause').hidden = true; $('bg-txt').textContent = `Updating search ${fmt(i)} of ${fmt(old.length)}`; }
      const batch = old.slice(i, i + 16), embs = await embedThumbs(batch.map((p) => p.thumb));
      for (const [k, p] of batch.entries()) {
        if (byPath.get(p.path) !== p) continue; // removed or indexed again meanwhile
        p.clip = p.emb;
        p.emb = embs[k];
        if (p.video) { p.video.frames = []; p.video.times = []; p.mtime = 0; } // searched by its thumbnail until then
        await db.putPhoto(p);
      }
    }
  } catch { /* the model could not load (offline): try again next visit */ }
  finally { upgrading = false; if (!job.total) $('bg-idx').hidden = true; }
  insightsDirty = true;
  if (mode.kind === 'search' || mode.kind === 'similar') runMode(mode);
  autoSaveIndex();
  readTextInPhotos();
}

/** Gives photos a CLIP embedding (for search in other languages), made from their thumbnails; one run at a time. */
let clipping: Promise<void> = Promise.resolve();
const withClip = (ps: Photo[]) => (clipping = clipping.catch(() => {}).then(async () => {
  const todo = ps.filter((p) => !p.clip);
  for (let i = 0; i < todo.length; i += 32) {
    if (todo.length > 32 && !job.total) { $('bg-idx').hidden = false; $('bg-pause').hidden = true; $('bg-txt').textContent = `Preparing other languages ${fmt(i)} of ${fmt(todo.length)}`; }
    const batch = todo.slice(i, i + 32), embs = await embedThumbs(batch.map((p) => p.thumb), 'clip');
    for (const [k, p] of batch.entries()) { p.clip = embs[k]; await db.putPhoto(p); }
  }
  if (todo.length > 32 && !job.total) $('bg-idx').hidden = true;
}));

/* ---------------- text inside photos (screenshots, receipts, documents) ---------------- */
const TEXTY = ['a document, receipt or text on paper', 'a screenshot of a phone or computer screen', 'handwritten notes on a whiteboard', 'a sign or poster with text'];
let textyEmbs: Float32Array[] | undefined;
let reading = false;
async function readTextInPhotos() {
  if (reading || job.total || upgrading) return;
  reading = true;
  try {
    textyEmbs ??= await embed(TEXTY);
    // only photos that might hold text (a 1 in 1,000,000 chance by SigLIP: 92% of screenshots, a fifth of camera photos);
    // reading every photo would take far too long. Photos read by an earlier version are read again.
    const min = cosAt(1e-6), texty = (e: Float32Array) => textyEmbs!.some((t) => dot(e, t) >= min);
    // a video: the stills that might hold text, read from the original at full size, so a video waits until its folder
    // is open (its thumbnail is one still of many). A video whose stills were dropped (an upgrade) waits to be indexed again.
    const stills = (p: Photo) => p.video!.frames.flatMap((e, i) => (texty(e) ? [i] : []));
    const todo = searchable(photos).filter((p) => p.ocr !== OCR_VERSION &&
      (p.video ? openers.has(p.path) && p.video.frames.length > 0 && stills(p).length > 0 : texty(p.emb)));
    for (const [i, p] of todo.entries()) {
      if (job.total) break; // indexing has priority
      $('bg-idx').hidden = false;
      $('bg-pause').hidden = true;
      $('bg-txt').textContent = `Reading text ${fmt(i + 1)} of ${fmt(todo.length)}`;
      if (p.video) {
        const v = p.video, at = stills(p), file = await original(p.path).catch(() => undefined);
        if (!file) continue; // the folder needs the user's OK again: tried on a later visit
        let got: Blob[];
        try { got = (await videoFrames(file, at.map((k) => v.times[k]), BIG_FRAME)).blobs; } catch { got = []; } // cannot be played: nothing to read
        const texts = v.times.map(() => '');
        for (const [k, b] of got.entries()) {
          if (job.total) break;
          try { texts[at[k]] = await readText(b); } catch (e) { if (i === 0 && k === 0) throw e; }
        }
        if (job.total) break; // read again from the start next time
        v.texts = texts;
        p.text = joinTexts(texts);
      } else {
        const src = (await viewable(p.path)) ?? p.thumb;
        try { p.text = await readText(src); } catch (e) { if (i === 0) throw e; }
      }
      if (byPath.get(p.path) !== p) continue; // removed or indexed again meanwhile
      p.ocr = OCR_VERSION;
      await db.putPhoto(p);
    }
    if (todo.length) autoSaveIndex();
  } catch {
    // the text reader could not load (for example offline on first use); try again next visit
  } finally {
    reading = false;
    if (!job.total) $('bg-idx').hidden = true;
  }
}

/* ---------------- sharper search: SigLIP2-Large, on graphics cards, in the background ---------------- */
// Measured on the owner's screenshots and control sets (CLAUDE.md, "Decisions"): clearly better on screenshots, about
// 750 MB to download, and slow: about 0.6 s a photo on integrated graphics, where the search model takes 0.13 s. So
// it is a choice, and it runs after the search model has indexed: search keeps using the search model until every
// photo it searches has the larger model's embedding, then switches.
const SHARP_V = 2; // which run of the model made the stored embeddings. 1: the q4f16 file, which WebGPU computed wrongly
let sharpOn = false;
try { sharpOn = localStorage.getItem('lumen-sharp') === 'on'; } catch { /* storage blocked */ }
const sharpReady = (ps: Photo[]) => sharpOn && ps.length > 0 && ps.every((p) => p.sharp);
/** Whether this browser can run the larger model: WebGPU with 16-bit maths. Without it, it would take hours. */
const gpuF16 = (async () => {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
    return !!(await gpu?.requestAdapter())?.features.has('shader-f16');
  } catch { return false; }
})();
let sharpening: Promise<void> = Promise.resolve();
/** Gives photos the larger model's embedding, made from their thumbnails, in the background; one run at a time. */
const sharpen = () => (sharpening = sharpening.catch(() => {}).then(async () => {
  if ((await db.getMeta<number>('sharp-v')) !== SHARP_V) { // embeddings from an earlier, faulty run: dropped once, made again below
    const stale = photos.filter((p) => p.sharp);
    for (const p of stale) delete p.sharp;
    for (const p of stale) await db.putPhoto(p);
    await db.setMeta('sharp-v', SHARP_V);
  }
  if (!sharpOn || !(await gpuF16)) return;
  const todo = photos.filter((p) => !p.sharp);
  if (!todo.length) return;
  const say = (t: string) => { if (!job.total && !reading) { $('bg-idx').hidden = false; $('bg-pause').hidden = true; $('bg-txt').textContent = t; } };
  try {
    await embed(['a photo'], 'sharp'); // its text model first, so the switch to it is not followed by a download
    for (let i = 0; i < todo.length && sharpOn; i += 16) {
      say(`Sharpening search ${fmt(i)} of ${fmt(todo.length)}`);
      const batch = todo.slice(i, i + 16), embs = await embedThumbs(batch.map((p) => p.thumb), 'sharp');
      for (const [k, p] of batch.entries()) { if (byPath.get(p.path) !== p) continue; p.sharp = embs[k]; await db.putPhoto(p); }
    }
  } finally { if (!job.total && !reading) $('bg-idx').hidden = true; }
  if (sharpOn && mode.kind === 'search') runMode(mode); // the results switch to the larger model
}));
/** Turns sharper search on or off (the search settings menu, or the × on its chip in the search box). */
function setSharp(on: boolean) {
  sharpOn = on;
  try { localStorage.setItem('lumen-sharp', on ? 'on' : 'off'); } catch { /* storage blocked */ }
  paintModes();
  if (!on) play('pop');
  toast(on
    ? 'Sharper search is on. It downloads a larger model once (about 750 MB) and scans your photos again in the background. Search switches to it when that is done.'
    : 'Sharper search is off.');
  if (on) sharpen().catch((e) => toast(friendly((e as Error).message)));
  else if (mode.kind === 'search') runMode(mode);
}
gpuF16.then((ok) => { $('m-sharp').hidden = !ok; paintModes(); });

/* ---------------- portable index: one hidden file inside each folder ---------------- */
async function saveIndex(f: Folder, ask: boolean) {
  if (!f.handle || !(await canWrite(f.handle as FolderHandle, ask))) return false;
  const ps = searchable(photos).filter((p) => fid(p.path) === f.id).map((p) => ({ ...p, path: rel(p.path) }));
  if (!ps.length) return false;
  // albums too, so clearing the browser's data does not lose them: the photos from this folder, and every smart album
  const mine = albums
    .map((a) => ({ ...a, paths: a.paths.filter((x) => fid(x) === f.id).map(rel) }))
    .filter((a) => a.query || a.paths.length);
  const blob = encodeIndex(ps, mine);
  await writeFileAt(f.handle as FolderHandle, INDEX_NAME, blob);
  f.saved = Date.now();
  await saveFolders();
  renderFolders();
  return blob.size;
}
let autoTimer: ReturnType<typeof setTimeout> | undefined;
/** Keeps saved index files up to date, but only in folders where the user chose to save one. */
const autoSaveIndex = () => {
  clearTimeout(autoTimer);
  autoTimer = setTimeout(() => { for (const f of folders) if (f.saved && reachable.has(f.id)) saveIndex(f, false).catch(() => {}); }, 3000);
};
/** If a folder carries a saved index, use it instead of indexing again. */
async function loadSavedIndex(f: Folder, map: Map<string, Opener>) {
  const file = await readFileAt(f.handle as FolderHandle, INDEX_NAME);
  if (!file) return;
  const saved = await decodeIndex(file).catch(() => undefined);
  if (!saved?.photos.length) return;
  const usable = saved.photos.filter((p) => map.has(p.path)).map((p) => ({ ...p, path: `${f.id}/${p.path}` }));
  for (const p of usable) { await db.putPhoto(p); addPhoto(p); }
  await mergeAlbums(f, saved.albums);
  f.saved = file.lastModified;
  await saveFolders();
  toast(`Loaded the index saved in “${f.name}”: ${photosN(usable.length)} ready without indexing again.`);
  upgradeIndex(); // an index saved by an earlier version
  sharpen().catch(() => {});
}

/**
 * Albums saved in a folder's index join the library: an album the library already has (same id) gains the folder's
 * photos it lists; others are added. So albums come back after the browser's data was cleared, or on another computer.
 */
async function mergeAlbums(f: Folder, saved: Album[]) {
  let changed = false;
  // albums deleted here stay deleted, even if the index of a folder that was away still lists them
  const gone = new Set((await db.getMeta<string[]>('albums-deleted')) ?? []);
  for (const s of saved) {
    if (gone.has(s.id)) continue;
    const paths = s.paths.map((x) => `${f.id}/${x}`).filter((x) => byPath.has(x));
    const a = albums.find((x) => x.id === s.id);
    if (a) {
      const add = paths.filter((x) => !a.paths.includes(x));
      if (!add.length) continue;
      a.paths.push(...add);
      await db.putAlbum(a);
    } else {
      if (!s.query && !paths.length) continue;
      const b: Album = { id: s.id, name: s.name, created: s.created, paths, ...(s.query ? { query: s.query } : {}) };
      albums.push(b);
      await db.putAlbum(b);
    }
    changed = true;
  }
  if (changed) { insightsDirty = true; if (currentView === 'insights') renderInsights(); }
}

/* ---------------- folders: list, reconnect, remove, wipe ---------------- */
// indexing that a closed tab interrupted: every photo indexed so far is kept, and opening the folder again carries on
// with the rest (sync() skips photos already indexed)
let unfinished = false;
/**
 * The header's one folder button. Usually "Folders" (the list, at the foot of Insights). When the browser needs the
 * user's OK again before Lumen may read a folder (after the tab or browser was closed), it turns orange and asks for
 * that: "Allow folder access". The owner found "Open folder again" vague, and two buttons one too many (2026-12-10).
 */
const needsAccess = () => body.state === 'ready' && folders.some((f) => !reachable.has(f.id));
/** The folders Lumen cannot read right now; those it can ask the browser about first (a click is then enough). */
const awayFolders = () => folders.filter((f) => !reachable.has(f.id)).sort((a, b) => +!a.handle - +!b.handle);
function paintReconnect() {
  const away = awayFolders(), b = $<HTMLButtonElement>('nav-folders'), need = needsAccess();
  b.classList.toggle('need', need);
  const text = !need ? 'Folders' : unfinished ? 'Continue indexing' : away[0]?.handle ? 'Allow folder access' : 'Choose your folder again';
  $('nav-folders-t').textContent = text;
  b.setAttribute('aria-label', text);
  b.title = !need ? 'Add or remove the folders Lumen searches'
    : unfinished ? 'Indexing stopped when Lumen was closed. Click to let Lumen read your folder again and finish.'
    : away[0]?.handle ? 'Your browser asks again each time Lumen is reopened. Click, then choose Allow: Lumen can then show your photos at full size and add new ones. Searching works without it.'
    : 'This browser cannot keep access to a folder. Choose it again to see your photos at full size and add new ones.';
}
async function reconnect() {
  const away = awayFolders();
  if (!away.length) return;
  if (!away[0].handle) return addFolder(); // browsers without folder access: open it again
  // after a closed tab, every folder that was away needs reading again; otherwise one at a time
  for (const f of unfinished ? away : away.slice(0, 1)) if (f.handle && (await hasAccess(f.handle as FolderHandle, true))) await connect(f, syncOn);
  paintReconnect();
}

function renderFolders() {
  const ul = $('folders');
  ul.replaceChildren(...folders.map((f) => {
    const mine = photos.filter((p) => fid(p.path) === f.id);
    const status = !reachable.has(f.id) ? (f.handle ? 'Waiting for access: choose “Allow folder access” at the top' : 'Choose it again to see full-size photos')
      : [syncOn ? 'Synced automatically' : 'Connected', f.saved && `index saved ${shortDate(f.saved)}`].filter(Boolean).join(' · ');
    const li = el('li', null, 'fo');
    const info = el('div', null, 'fo-info');
    info.append(el('b', f.name), el('span', `${mediaN(mine)} · ${status}`, 'meta'));
    const acts = el('div', null, 'fo-acts');
    if (f.handle) {
      const c = el('button', 'Check now', 'ghost') as HTMLButtonElement;
      c.type = 'button';
      c.title = 'Look for new photos in this folder';
      c.onclick = async () => {
        if (!(await hasAccess(f.handle as FolderHandle, true))) return;
        const n = await connect(f);
        if (n >= 0) toast(n ? `Found ${photosN(n)} to index in “${f.name}”.` : `“${f.name}” is up to date.`);
        renderFolders();
      };
      acts.append(c);
      const s = el('button', f.saved ? 'Update index' : 'Save index', 'ghost') as HTMLButtonElement;
      s.type = 'button';
      s.onclick = async () => {
        try {
          const size = await saveIndex(f, true);
          toast(size ? `Saved the index into “${f.name}” (${bytes(size)}). It opens ready to search on any computer.` : 'Saving the index needs permission to write into the folder.');
        } catch (e) { toast(`Couldn’t save the index: ${(e as Error).message}`); }
      };
      acts.append(s);
    }
    const r = el('button', 'Remove', 'ghost subtle') as HTMLButtonElement;
    r.type = 'button';
    r.onclick = () => removeFolder(f);
    acts.append(r);
    li.append(info, acts);
    return li;
  }));
  fillFolders();
  $('sync-say').textContent = syncOn ? 'Automatic sync is on: photos you add to these folders are indexed by themselves.' : 'Automatic sync is off: new photos wait until you choose Check now.';
  $('sync-toggle').textContent = syncOn ? 'Turn off' : 'Turn on';
}
$('sync-toggle').onclick = () => setSync(!syncOn);

async function removeFolder(f: Folder) {
  if (!confirm(`Remove “${f.name}” from Lumen?\n\nYour photos aren’t touched. Lumen just stops searching this folder.`)) return;
  const prefix = `${f.id}/`, gone = photos.filter((p) => p.path.startsWith(prefix)).map((p) => p.path);
  await db.deletePhotos(gone);
  for (const k of [...openers.keys()]) if (k.startsWith(prefix)) openers.delete(k);
  folders = folders.filter((x) => x !== f);
  reachable.delete(f.id);
  unwatch(f.id);
  await saveFolders();
  setPhotos(photos.filter((p) => !p.path.startsWith(prefix)));
  if (!photos.length) { setState('empty'); return; }
  updateCounts();
  fillYears();
  renderInsights();
  toast(`Removed “${f.name}”.`);
}

async function clearEverything() {
  if (!confirm('Clear everything Lumen keeps in this browser?\n\nThis deletes the index, albums, recent searches, settings and the downloaded models (they download again next time). Your photos, and any index files saved in your folders, are not touched.')) return;
  await db.close();
  const dbs = await indexedDB.databases?.().catch(() => []) ?? [];
  await Promise.all(dbs.map((d) => d.name && new Promise((r) => { const q = indexedDB.deleteDatabase(d.name!); q.onsuccess = q.onerror = q.onblocked = r; })));
  for (const k of await caches.keys().catch(() => [])) await caches.delete(k);
  try { localStorage.clear(); } catch { /* storage blocked */ }
  location.reload();
}
$('wipe').onclick = clearEverything;
$('wipe2').onclick = clearEverything;
$('add-folder').onclick = () => addFolder();
// the header's Folders button: the list lives at the foot of Insights, where nobody looked for it
$('nav-folders').onclick = async () => {
  if (needsAccess()) return reconnect();
  const p = $('folders-panel');
  if (currentView === 'insights') return p.scrollIntoView({ behavior: calm.matches ? 'instant' : 'smooth' });
  await setView('insights', p);
  p.scrollIntoView({ behavior: 'instant' }); // again: Insights drawn for the first time has grown above the panel
};
// a folder dragged onto the page is added like one chosen in the folder window (Chrome, Edge and the desktop app).
// Anything else dropped outside the search box is ignored, instead of the browser opening it in place of Lumen.
document.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
document.addEventListener('drop', async (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  const item = [...e.dataTransfer.items].find((i) => i.kind === 'file') as (DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }) | undefined;
  if (!item?.getAsFileSystemHandle || document.querySelector('dialog[open]')) return;
  const h = await item.getAsFileSystemHandle().catch(() => null);
  if (h?.kind === 'directory') addFolder(h as FolderHandle);
});

/** Moves older single-folder libraries to the folder list (photo paths gain the folder's id). */
async function loadFolders() {
  const saved = await db.getMeta<Folder[]>('folders');
  if (saved) return saved;
  const old = await db.getMeta<FolderHandle | null>('folder');
  const all = await db.allPhotos();
  if (!all.length) return [];
  const f: Folder = { id: newId(), name: old?.name ?? 'Folder', handle: old ?? undefined, saved: await db.getMeta<number>('indexSaved') };
  for (const p of all) await db.putPhoto({ ...p, path: `${f.id}/${p.path}` });
  await db.deletePhotos(all.map((p) => p.path));
  for (const a of await db.allAlbums()) await db.putAlbum({ ...a, paths: a.paths.map((x) => `${f.id}/${x}`) });
  await db.setMeta('folders', [f]);
  await db.setMeta('folder', null);
  return [f];
}

/* ---------------- privacy proof: every connection, and "0 photos sent" ---------------- */
const net = new Map<string, { n: number; bytes: number }>();
let sentWithData = 0; // requests that carried data (counted by the service worker); Lumen makes none
const purpose = (host: string) =>
  host === location.host ? 'Lumen app files'
  : /huggingface|(^|\.)hf\.co$/.test(host) ? 'Models · one-time download'
  : 'Download';
function noteNet(url: string, size = 0) {
  let host: string;
  try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) return; host = u.host; } catch { return; }
  const e = net.get(host) ?? { n: 0, bytes: 0 };
  e.n++;
  e.bytes += size;
  net.set(host, e);
  if ($<HTMLDialogElement>('net').open) paintNet();
}
new PerformanceObserver((l) => l.getEntries().forEach((e) => noteNet(e.name, (e as PerformanceResourceTiming).transferSize)))
  .observe({ type: 'resource', buffered: true });
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type !== 'net') return;
  if (e.data.method !== 'GET' && e.data.method !== 'HEAD') { sentWithData++; paintProof(); }
});
const paintProof = () => { $('proof-n').textContent = `${sentWithData} photos sent`; };
function paintNet() {
  paintProof();
  $('net-sent').textContent = `${sentWithData} photos sent`;
  $('net-list').replaceChildren(...[...net].sort((a, b) => b[1].bytes - a[1].bytes).map(([host, e]) => {
    const li = el('li');
    li.append(el('b', host), el('span', `${purpose(host)} · ${e.n} download${e.n === 1 ? '' : 's'}${e.bytes ? ` · ${bytes(e.bytes)}` : ''}`, 'meta'));
    return li;
  }));
  if (proState?.contacted && proState.host) {
    // Lumen Pro's licence check is made by the desktop app itself, not by this page: listed here all the same
    const li = el('li'), last = proState.checked ? ` · last on ${shortDate(proState.checked * 1000)}` : '';
    li.append(el('b', proState.host), el('span', proState.key
      ? `Lumen Pro licence check · sends your licence key and a scrambled ID for this computer, about once a day · never photos, file names or searches${last}`
      : 'Lumen Pro trial · sent one scrambled ID for this computer, once · never photos, file names or searches', 'meta'));
    $('net-list').append(li);
    $('net-what').textContent = 'Every connection Lumen made is listed here. All are downloads but one: Lumen Pro checking its licence. None of them carries your photos.';
  }
  $('net-online').textContent = navigator.onLine ? 'You’re online.' : 'You’re offline right now, and Lumen still works.';
}
$('proof').onclick = () => { paintNet(); $<HTMLDialogElement>('net').showModal(); };
addEventListener('online', () => $<HTMLDialogElement>('net').open && paintNet());
addEventListener('offline', () => $<HTMLDialogElement>('net').open && paintNet());

/* ---------------- photos view: library, search, similar, albums, sets ---------------- */
type Mode =
  | { kind: 'library' }
  | { kind: 'search'; q: string }
  | { kind: 'similar'; path: string }
  | { kind: 'photo'; q: string }        // photos like one the user dropped, pasted or picked (qPhoto); q: date and place words
  | { kind: 'album'; id: string }
  | { kind: 'set'; title: string; label: string; paths: string[]; coll?: true } // coll: one of the Insights collections
  | { kind: 'dupes' }
  | { kind: 'clean'; cat: 'shots' | 'videos' }  // Free up space: screenshots, or large videos
  | { kind: 'person'; id: string };             // the photos one person's face is in
let mode: Mode = { kind: 'library' };
/**
 * What the page showed, so a closed tab opens where it was: the view, and a search, album or "similar" (a dropped
 * photo or a long list of paths is not kept, and opens the library instead). The index itself is in IndexedDB.
 */
const LAST = 'lumen-last';
function saveLast() {
  const m = mode.kind === 'search' || mode.kind === 'album' || mode.kind === 'similar' ? mode : { kind: 'library' };
  try { localStorage.setItem(LAST, JSON.stringify({ view: currentView, mode: m })); } catch { /* storage blocked */ }
  historyStep();
}

/* ---------------- the browser's Back and Forward (the website only; the desktop app has no such buttons) ---------------- */
// Each list or view the user goes to is one step in the tab's history (the address stays the same). Back and Forward
// show that step again without adding one; a list that runs again by itself (the year filter) adds none either.
let replaying = false;
if (!desktop) history.scrollRestoration = 'manual'; // a list starts at its top (runMode), whatever the browser remembers
function historyStep() {
  if (desktop || replaying || body.state !== 'ready') return;
  const st = { lumen: 1, view: currentView, mode }, was = history.state as typeof st | null;
  if (was?.lumen && was.view === st.view && JSON.stringify(was.mode) === JSON.stringify(st.mode)) return;
  try { if (was?.lumen) history.pushState(st, ''); else history.replaceState(st, ''); }
  catch { /* a very long list of photos (a collection's) is more than the browser keeps: that step is skipped */ }
}
addEventListener('popstate', (e) => {
  const st = (e as PopStateEvent).state as { lumen?: number; view: 'search' | 'insights'; mode: Mode } | null;
  if (desktop || !st?.lumen || body.state !== 'ready') return;
  const was = st.mode;
  // what is gone since (an album deleted, a person merged, the dropped photo of a search by photo) opens the library
  const gone = (was.kind === 'album' && !albums.some((a) => a.id === was.id)) || (was.kind === 'person' && !people.some((p) => p.id === was.id))
    || (was.kind === 'similar' && !byPath.has(was.path)) || (was.kind === 'photo' && !qPhoto);
  const m: Mode = gone ? { kind: 'library' } : was;
  replaying = true;
  try {
    document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach((d) => d.close());
    if (st.view === 'insights') { setView('insights'); return; }
    setView('search');
    if (JSON.stringify(m) !== JSON.stringify(mode)) {
      $<HTMLInputElement>('q').value = m.kind === 'search' ? m.q : '';
      runMode(m);
      scrollTo({ top: document.querySelector<HTMLElement>('.melt')?.offsetTop ?? 0, behavior: 'instant' });
    }
  } finally { replaying = false; }
});
function lastMode(): { view?: string; mode: Mode } {
  let last: { view?: string; mode?: Mode } | null = null;
  try { last = JSON.parse(localStorage.getItem(LAST) ?? 'null'); } catch { /* storage blocked or unreadable */ }
  const m = last?.mode;
  const ok = m?.kind === 'search' ? !!m.q : m?.kind === 'album' ? albums.some((a) => a.id === m.id) : m?.kind === 'similar' ? byPath.has(m.path) : false;
  return { view: last?.view, mode: ok ? m! : { kind: 'library' } };
}
let list: Photo[] = [];
let hero = false;
let ranked = false; // the list is in order of relevance: never headed by years, even when a few results happen to be in date order
let keep = new Set<string>();   // duplicates review: the photo to keep in each set
let dupSets: ReturnType<typeof duplicates> = [];
let lastQ: Float32Array | undefined; // the last search, so a video opens at its best-matching moment
let rest: Photo[] = [];              // the last search's photos below the cutoff, closest first ("Show more")
let token = 0;

/* search in any language: a second text model, used when switched on or when the query isn't in Latin script */
let anyLang = false;
try { anyLang = localStorage.getItem('lumen-lang') === 'any'; } catch { /* storage blocked */ }
/** Turns search in any language on or off (the search settings menu, or the × on its chip). */
function setLang(on: boolean) {
  anyLang = on;
  try { localStorage.setItem('lumen-lang', on ? 'any' : 'en'); } catch { /* storage blocked */ }
  paintModes();
  if (!on) play('pop');
  toast(on ? 'Search in any language is on. It downloads a language model once (about 225 MB).' : 'Search in any language is off.');
  if (on) withClip(photos).catch(() => {}); // get ready in the background
}

/**
 * A plain-language search: date and place filters come out of the sentence, the rest is matched by content.
 * Both what photos show and the text read from them count. Only photos that match are shown.
 */
async function searchItems(q: string) {
  const pq = readQuery(q);
  const pool = photos.filter((p) => passes(pq, p));
  let items: Photo[], ranked: Photo[] = []; // ranked: every photo, closest first, for "Show more"
  let sure = false; // whether the first result is clearly right, which earns it the large tile
  const sharpPool = searchable(pool);
  if (pq.text && sharpReady(sharpPool)) {
    // sharper search: every photo here has the larger model's embedding. That model reads other languages too.
    // A video is matched by its thumbnail (its frames have only the search model's embeddings), so it opens at the start.
    const [e] = await embed([pq.text], 'sharp');
    lastQ = undefined;
    const view = sharpPool.map((p) => ({ emb: p.sharp!, text: p.text, p }));
    items = results(view, e, pq.text, SHARP).map((x) => x.p);
    ranked = closest(view, e, SHARP).map((x) => x.p);
    sure = !!items[0] && (chance(dot(items[0].sharp!, e), SHARP) >= 0.03 || hasPhrase(items[0].text, pq.text));
  } else if (pq.text) {
    const multi = anyLang || /[^\u0000-ɏ\s\d.,'’"-]/.test(pq.text); // non-Latin script: use the multilingual model
    if (multi) {
      // other languages match CLIP embeddings, whose scores are not calibrated: keep hits close to the best one
      const [[e]] = await Promise.all([embed([pq.text], 'multi'), withClip(pool)]);
      lastQ = undefined;
      const hits = pool.map((p) => ({ item: p, score: dot(p.clip!, e) })).sort((a, b) => b.score - a.score);
      const byText = pool.filter((p) => hasPhrase(p.text, pq.text)), seen = new Set(byText);
      items = [...byText, ...hits.slice(0, cutoffAbove(hits, 0.25, 0.03, 3)).map((x) => x.item).filter((p) => !seen.has(p))];
      sure = byText.length > 0; // these scores have no calibrated chance: only a text match is sure
      ranked = hits.map((x) => x.item);
    } else {
      const [e] = await embed([pq.text]);
      lastQ = e;
      items = results(searchable(pool), e, pq.text);
      ranked = closest(searchable(pool), e); // ponytail: a second sort, ~30 ms on 10k photos; make it lazy if that shows
      // a 3% chance or the words themselves: the first result was then right in 57 of 59 labelled screenshot searches
      // (in 66 of 74 when it was always large), so a doubtful best match is shown at normal size
      sure = !!items[0] && (chance(similarity(items[0], e)) >= 0.03 || hasPhrase(items[0].text, pq.text));
    }
  } else { lastQ = undefined; items = pool.sort((a, b) => b.taken - a.taken); }
  // a file name or a camera typed in comes first: "IMG_4001", "canon r6" (look-alike search cannot read either)
  const named = pq.text ? byFile(pool, pq.text) : [];
  if (named.length) { const n = new Set(named); items = [...named, ...items.filter((p) => !n.has(p))]; sure = true; }
  const what = [pq.text && `for “${pq.shown}”`, ...pq.labels].filter(Boolean).join(' · '); // as typed: “dog in the park”, not “dog the park”
  const seen = new Set(items);
  return { items, what, ranked: !!pq.text, sure, rest: ranked.filter((p) => !seen.has(p)) };
}

async function runMode(m: Mode) {
  const asked = m !== mode; // false when the same search runs again by itself (the year filter, sharper search finishing)
  mode = m;
  saveLast();
  const my = ++token;
  select(false);
  let items: Photo[] = [], k = '', h = '';
  hero = false;
  rest = [];
  keep = new Set();
  if (m.kind === 'library') {
    lastQ = undefined;
    items = [...photos].sort((a, b) => b.taken - a.taken);
    k = 'Library · newest first';
    h = mediaN(items);
  } else if (m.kind === 'search') {
    $('res-h').textContent = 'Searching…';
    shutter();
    searchWaits = true;
    try {
      const r = await searchItems(m.q).finally(() => { searchWaits = false; });
      if (my !== token) return;
      items = r.items;
      rest = r.rest;
      hero = r.ranked && r.sure;
      k = r.ranked ? 'Results · sorted by relevance' : 'Results · newest first';
      h = r.ranked ? `${resultsN(items.length)} <span>${esc(r.what)}</span>` : `${mediaN(items)} <span>${esc(r.what)}</span>`;
    } catch (e) { $('res-h').textContent = ''; toast(friendly((e as Error).message)); return; }
  } else if (m.kind === 'similar') {
    const p = byPath.get(m.path);
    if (!p) return;
    lastQ = p.emb;
    const hits = rank(photos.filter((x) => x !== p && x.emb.length === p.emb.length), p.emb); // same model only, while upgrading
    items = [p, ...hits.slice(0, cutoffAbove(hits, 0.7, 1, 4)).map((x) => x.item)];
    hero = true;
    k = 'Similar photos · sorted by relevance';
    h = `${resultsN(items.length)} <span>like ${esc(p.name)}</span>`;
  } else if (m.kind === 'photo') {
    if (!qPhoto) return runMode({ kind: 'library' });
    $('res-h').textContent = 'Searching…';
    shutter();
    try {
      const photo = qPhoto;
      searchWaits = true;
      photo.emb ??= (await embedThumbs([photo.blob]).finally(() => { searchWaits = false; }))[0];
      if (my !== token) return;
      // the photo is matched by look; words in the box can only narrow it by date, place or person
      const pq = readQuery(m.q);
      const pool = photos.filter((p) => p.emb.length === photo.emb!.length && passes(pq, p));
      const hits = rank(pool, photo.emb), n = Math.min(hits.length, cutoffAbove(hits, 0.7, 1, 4)); // as "Find similar"
      items = hits.slice(0, n).map((x) => x.item);
      rest = hits.slice(n).map((x) => x.item);
      lastQ = photo.emb;
      hero = !!hits[0] && hits[0].score >= 0.9; // a copy of the photo itself, or nearly
      k = 'Photos like yours · sorted by relevance';
      h = `${resultsN(items.length)} <span>like ${esc(photo.name)}${pq.labels.length ? ` · ${esc(pq.labels.join(' · '))}` : ''}</span>`;
    } catch (e) { $('res-h').textContent = ''; toast(friendly((e as Error).message)); return; }
  } else if (m.kind === 'album') {
    const a = albums.find((x) => x.id === m.id);
    if (!a) return runMode({ kind: 'library' });
    if (a.query) {
      $('res-h').textContent = 'Updating…';
      try { items = (await searchItems(a.query)).items; } catch { items = []; }
      if (my !== token) return;
      k = `Smart album · “${a.query}” · updates automatically`;
    } else {
      items = a.paths.map((p) => byPath.get(p)).filter((p): p is Photo => !!p);
      k = 'Album';
    }
    h = `${esc(a.name)} <span>${mediaN(items)}</span>`;
  } else if (m.kind === 'dupes') {
    dupSets = duplicates(searchable(photos));
    // only true copies are pre-selected; burst frames and re-crops are kept until the user picks between them
    const copy = new Set(dupSets.flatMap((s) => s.copies));
    keep = new Set(dupSets.flatMap((s) => s.paths.filter((p) => !copy.has(p))));
    items = dupSets.flatMap((s) => s.paths.map((p) => byPath.get(p)!));
    k = copy.size ? 'Duplicates and similar shots · only exact copies are pre-selected' : 'Similar shots · nothing is selected until you choose';
    h = `${fmt(dupSets.length)} set${dupSets.length === 1 ? '' : 's'} <span>${bytes(dupSets.reduce((t, s) => t + s.bytes, 0))} in exact copies</span>`;
  } else if (m.kind === 'person') {
    const who = people.find((x) => x.id === m.id);
    if (!who) return runMode({ kind: 'library' });
    items = photos.filter((p) => p.faces?.some((f) => f.person === m.id)).sort((a, b) => b.taken - a.taken);
    k = who.name ? 'Person · newest first' : 'Person · not named yet';
    h = `${esc(who.name ?? 'Who is this?')} <span>${mediaN(items)}</span>`;
  } else if (m.kind === 'clean') {
    const part = (await cleanable())[m.cat];
    if (my !== token) return;
    items = part.paths.map((p) => byPath.get(p)!);
    k = m.cat === 'shots' ? 'Free up space · every screenshot is pre-selected' : 'Free up space · largest first · select the ones to remove';
    h = `${m.cat === 'shots' ? 'Screenshots' : 'Large videos'} <span>${bytes(part.bytes)} · ${photosN(items.length).replace('photo', m.cat === 'shots' ? 'photo' : 'video')}</span>`;
  } else {
    items = m.paths.map((p) => byPath.get(p)).filter((p): p is Photo => !!p);
    k = m.label;
    h = `${esc(m.title)} <span>${mediaN(items)}</span>`;
  }
  const year = $<HTMLSelectElement>('year').value, inFolder = $<HTMLSelectElement>('folder').value;
  if (year || inFolder) {
    // ponytail: filtered after ranking, as the year always was; a search's cutoff is still set against the whole library
    const keep = (p: Photo) => (!year || new Date(p.taken).getFullYear() === +year) && (!inFolder || fid(p.path) === inFolder);
    const all = items;
    items = items.filter(keep);
    rest = rest.filter(keep);
    if (items.length !== all.length) h = h.replace(resultsN(all.length), resultsN(items.length)).replace(mediaN(all), mediaN(items)); // the heading counts what is shown
  }
  if (asked && items.length && (m.kind === 'search' || m.kind === 'photo' || m.kind === 'similar')) play('land');
  smooth(() => {
    list = items;
    ranked = k.includes('relevance');
    $('res-k').textContent = k;
    $('res-h').innerHTML = h;
    $('all').hidden = m.kind === 'library';
    $('alb-export').hidden = $('alb-delete').hidden = m.kind !== 'album';
    $('smart-save').hidden = m.kind !== 'search';
    $('dup-compare').hidden = m.kind !== 'dupes' || !items.length;
    $('dup-move').hidden = $('clean-del').hidden = (m.kind !== 'dupes' && m.kind !== 'clean') || !items.length;
    $('person-name').hidden = m.kind !== 'person';
    $('coll-hide').hidden = $('sel-notcoll').hidden = !(m.kind === 'set' && m.coll);
    $('person-name').textContent = m.kind === 'person' && people.find((x) => x.id === m.id)?.name ? 'Rename' : 'Add a name';
    $('sel-notthem').hidden = m.kind !== 'person';
    $('none').hidden = !!items.length;
    $('none').textContent = m.kind === 'search' || m.kind === 'photo' ? 'No photos match your search.' : 'No photos match.';
    $('more-row').hidden = !rest.length;
    renderOnThisDay();
    renderGrid();
    // a new list starts at its top, with the search box still in view above it (to refine the search)
    const top = $('qwrap').getBoundingClientRect().top - 84;
    if (asked && top < 0) scrollBy({ top, behavior: 'instant' });
  });
  list = items;
  if (m.kind === 'dupes' && list.length) {
    select(true);
    list.forEach((p) => { if (!keep.has(p.path)) picked.add(p.path); });
    paintSel();
  }
  if (m.kind === 'clean' && list.length) {
    select(true);
    if (m.cat === 'shots') list.forEach((p) => picked.add(p.path));
    paintSel();
  }
}

/* ---------------- on this day: photos from today's date in past years ---------------- */
function renderOnThisDay() {
  const sec = $('otd');
  paintRecapBanner();
  if (mode.kind !== 'library' || !photos.length) { sec.hidden = true; return; }
  const now = new Date(), y0 = now.getFullYear(), today = +new Date(y0, now.getMonth(), now.getDate());
  const near = (t: number, days: number) => {
    const d = new Date(t);
    return d.getFullYear() < y0 && Math.abs(+new Date(y0, d.getMonth(), d.getDate()) - today) <= days * 864e5;
  };
  let days = 0, hits = photos.filter((p) => near(p.taken, 0));
  if (!hits.length) { days = 3; hits = photos.filter((p) => near(p.taken, 3)); }
  if (!hits.length) { sec.hidden = true; return; }
  const years = new Map<number, Photo[]>();
  for (const p of hits) { const y = new Date(p.taken).getFullYear(); (years.get(y) ?? years.set(y, []).get(y)!).push(p); }
  const head = el('div', null, 'otd-head');
  head.append(el('h3', days ? 'This week, years ago' : 'On this day'), el('span', longDate(now).replace(/^\w+, /, ''), 'meta'));
  const row = el('div', null, 'otd-row');
  for (const [y, ps] of [...years].sort((a, b) => b[0] - a[0])) {
    ps.sort((a, b) => a.taken - b.taken);
    const ago = y0 - y, title = `${ago} year${ago > 1 ? 's' : ''} ago`;
    const card = el('button', null, 'otd-card') as HTMLButtonElement;
    card.type = 'button';
    const strip = el('div', null, 'otd-strip');
    for (const p of ps.slice(0, 4)) { const i = new Image(); i.src = thumb(p.path); i.alt = ''; strip.append(i); }
    const txt = el('div', null, 'otd-txt');
    txt.append(el('b', title), el('span', `${dateRange(ps[0].taken, ps.at(-1)!.taken)} · ${mediaN(ps)}`, 'meta'));
    card.append(strip, txt);
    card.onclick = () => runMode({ kind: 'set', title, label: days ? 'This week, years ago' : 'On this day', paths: ps.map((p) => p.path) });
    row.append(card);
  }
  sec.replaceChildren(head, row);
  sec.hidden = false;
}

/* duplicates: move the selected extras out of their folders, into a folder the user chooses */
async function moveExtras(paths: string[]) {
  if (!paths.length) return;
  const groups = new Map<Folder, string[]>();
  for (const p of paths) { const f = folderOf(p); if (f) (groups.get(f) ?? groups.set(f, []).get(f)!).push(p); }
  if (!canPickFolder || [...groups.keys()].some((f) => !f.handle || !reachable.has(f.id)))
    return toast('Moving files needs Chrome or Edge, with the folders connected.');
  for (const f of groups.keys()) if (!(await canWrite(f.handle as FolderHandle, true))) return toast(`Moving files needs permission to change “${f.name}”.`);
  let dest: FileSystemDirectoryHandle;
  try { dest = await pickDestination(); } catch { return; }
  for (const f of folders) if (f.handle && (await dest.isSameEntry(f.handle))) return toast('Choose a folder that isn’t part of your library.');
  if (!confirm(`Move ${photosN(paths.length)} to “${dest.name}”?\n\nEach file is copied there first, then removed from its folder.`)) return;
  const moved: string[] = [];
  for (const [f, ps] of groups) moved.push(...(await moveFiles(f.handle as FolderHandle, dest, ps.map(rel))).map((r) => `${f.id}/${r}`));
  await db.deletePhotos(moved);
  for (const p of moved) openers.delete(p);
  setPhotos(photos.filter((p) => !moved.includes(p.path)));
  updateCounts();
  toast(moved.length === paths.length ? `Moved ${photosN(moved.length)} to “${dest.name}”.` : `Moved ${fmt(moved.length)} of ${photosN(paths.length)}. The rest were left in place.`);
  autoSaveIndex();
  runMode(mode);
}

/* ---------------- free up space: duplicates, screenshots and large videos, reviewed and then removed ---------------- */
/** What can be cleared out (insights.ts `freeable`). Screenshots are told by name and, when the search model is at hand, by look. */
async function cleanable(dups = duplicates(searchable(photos))) {
  let shotLike: string[] = [];
  try {
    labelEmbs ??= (await embed(LABELS.map(([, q]) => q))).map((emb, i) => ({ name: LABELS[i][0], emb }));
    shotLike = collections(searchable(photos), labelEmbs).find((c) => c.name === 'Screenshots')?.paths ?? [];
  } catch { /* the text model is not available (offline, first use): file names only */ }
  return freeable(photos, dups, new Set(shotLike), new Set(albums.flatMap((a) => a.paths)));
}
const BIN = os === 'mac' ? 'Trash' : 'Recycle Bin';
$('clean-del').textContent = desktop ? `Move selected to ${BIN}` : 'Delete selected…';
/**
 * Removes the selected files from their folders. The desktop app moves them to the Recycle Bin or Trash, where they
 * can be restored. A browser has no such thing: there the files are deleted for good, after saying so.
 */
async function removePhotos(paths: string[]) {
  if (!paths.length) return toast('Select the photos to remove first.');
  const groups = new Map<Folder, string[]>();
  for (const p of paths) { const f = folderOf(p); if (f) (groups.get(f) ?? groups.set(f, []).get(f)!).push(p); }
  if ([...groups.keys()].some((f) => !f.handle || !reachable.has(f.id)))
    return toast('Removing files needs Chrome, Edge or the desktop app, with the folders connected.');
  const size = bytes(paths.reduce((t, p) => t + (byPath.get(p)?.size ?? 0), 0)), n = photosN(paths.length).replace('photo', 'file');
  const removed: string[] = [];
  if (desktop) {
    if (!confirm(`Move ${n} (${size}) to the ${BIN}?\n\nYou can restore them from there until it is emptied.`)) return;
    for (const [f, ps] of groups) {
      // the app learns where a folder is on disk as it gives the page access to it: asking to write makes sure it has
      await canWrite(f.handle as FolderHandle, true).catch(() => false);
      const done = await desktop.trash(ps.map((p) => ({ rel: rel(p), size: byPath.get(p)!.size }))).catch(() => [] as boolean[]);
      ps.forEach((p, i) => { if (done[i]) removed.push(p); });
    }
  } else {
    for (const f of groups.keys()) if (!(await canWrite(f.handle as FolderHandle, true))) return toast(`Removing files needs permission to change “${f.name}”.`);
    if (!confirm(`Delete ${n} (${size}) for good?\n\nA browser can’t use the ${BIN}: these files are deleted from your folder at once and can’t be brought back.\n\nTo keep a way back, cancel and choose “Move selected to folder…”.`)) return;
    for (const [f, ps] of groups) removed.push(...(await removeFiles(f.handle as FolderHandle, ps.map(rel))).map((r) => `${f.id}/${r}`));
  }
  if (removed.length) play('crumple'); // paper crushed, as a Mac does on emptying its Trash (owner's request)
  const freed = removed.reduce((t, p) => t + (byPath.get(p)?.size ?? 0), 0), gone = new Set(removed);
  await db.deletePhotos(removed);
  for (const p of removed) openers.delete(p);
  setPhotos(photos.filter((p) => !gone.has(p.path)));
  updateCounts();
  fillYears();
  const done = desktop ? `Moved to the ${BIN}` : 'Deleted';
  toast(removed.length === paths.length ? `${done}: ${n}. ${bytes(freed)} freed${desktop ? ` once you empty the ${BIN}` : ''}.`
    : `${done}: ${fmt(removed.length)} of ${n}. The rest were left in place.`, 6000);
  autoSaveIndex();
  runMode(mode);
}
$('clean-del').onclick = () => removePhotos([...picked]);
$('sel-del').textContent = $('vw-del').textContent = desktop ? `Move to ${BIN}` : 'Delete…';
$('sel-del').onclick = () => removePhotos([...picked]);
$('vw-del').onclick = () => { const p = list[vAt].path; viewer.close(); removePhotos([p]); };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const resultsN = (n: number) => `${fmt(n)} result${n === 1 ? "" : "s"}`;

/* duplicates, side by side: one set at a time, pick the one to keep */
const cmp = $<HTMLDialogElement>('cmp');
let cmpAt = 0;
function paintCompare() {
  const s = dupSets[cmpAt];
  if (!s) return;
  $('cmp-title').textContent = `Set ${cmpAt + 1} of ${dupSets.length}`;
  $<HTMLButtonElement>('cmp-prev').disabled = cmpAt === 0;
  $<HTMLButtonElement>('cmp-next').disabled = cmpAt === dupSets.length - 1;
  $('cmp-row').replaceChildren(...s.paths.map((path) => {
    const p = byPath.get(path)!, kept = keep.has(path);
    const card = el('figure', null, `cmp-card${kept ? ' kept' : ''}`);
    const img = new Image();
    img.src = thumb(path);
    img.alt = p.name;
    viewable(path).then((b) => { if (b && img.isConnected) img.src = URL.createObjectURL(b); });
    const info = el('figcaption');
    info.append(el('b', p.name));
    for (const line of [`${p.w} × ${p.h}`, bytes(p.size), longDate(p.taken), p.camera, folderOf(path)?.name].filter(Boolean)) info.append(el('span', line!, 'meta'));
    const k = el('button', kept ? 'Keeping this one' : 'Keep this one', kept ? 'btn pri' : 'btn') as HTMLButtonElement;
    k.type = 'button';
    k.onclick = () => {
      for (const x of s.paths) { keep.delete(x); picked.add(x); }
      keep.add(path);
      picked.delete(path);
      s.keep = path;
      paintCompare();
    };
    card.append(img, info, k);
    return card;
  }));
}
$('dup-compare').onclick = () => { cmpAt = 0; paintCompare(); cmp.showModal(); };
$('cmp-prev').onclick = () => { cmpAt = Math.max(0, cmpAt - 1); paintCompare(); };
$('cmp-next').onclick = () => { cmpAt = Math.min(dupSets.length - 1, cmpAt + 1); paintCompare(); };
$('cmp-done').onclick = () => { cmp.close(); renderGrid(); paintSel(); }; // update at once; the close event (Esc) follows later
$('cmp-close').onclick = () => cmp.close();
cmp.addEventListener('close', () => { renderGrid(); paintSel(); });
cmp.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight') $('cmp-next').click();
  else if (e.key === 'ArrowLeft') $('cmp-prev').click();
});

const search = (q: string) => {
  q = q.trim();
  if (!q) return runMode({ kind: 'library' });
  $<HTMLInputElement>('q').value = q;
  remember(q);
  setView('search');
  runMode({ kind: 'search', q });
  document.querySelector('.melt')?.scrollIntoView({ behavior: 'smooth' });
};

function fillYears() {
  const sel = $<HTMLSelectElement>('year'), cur = sel.value;
  const years = [...new Set(photos.map((p) => new Date(p.taken).getFullYear()))].sort((a, b) => b - a);
  sel.replaceChildren(new Option('Any date', ''), ...years.map((y) => new Option(String(y), String(y))));
  sel.value = years.includes(+cur) ? cur : '';
  fillFolders();
}
function fillFolders() {
  const sel = $<HTMLSelectElement>('folder'), cur = sel.value;
  sel.querySelectorAll('option').forEach((o) => o.remove()); // the <button> inside (the icon) stays
  sel.append(new Option('All folders', ''), ...folders.map((f) => new Option(f.name, f.id)));
  sel.value = folders.some((f) => f.id === cur) ? cur : '';
  sel.hidden = folders.length < 2;
  folderTitle();
}
/** The icon says nothing, so its name and tooltip say which folder is searched. */
function folderTitle() {
  const sel = $<HTMLSelectElement>('folder'), name = sel.selectedOptions[0]?.text ?? 'All folders';
  sel.title = sel.ariaLabel = `Search in: ${sel.value ? name : 'all folders'}`;
}

/* grid: a mosaic of three tiles (an upright one, a big wide one, and small wide ones in pairs), each placed by
   mosaic.ts so that every band is filled from edge to edge. The best match is the large tile. */
const PAGE = 60;
let shown = 0;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/* sharp tiles: a tile near the screen swaps its 512 px thumbnail for the original, scaled to the tile, while its folder is open */
const near = new Set<HTMLElement>(), waiting: HTMLElement[] = [];
let sharpBusy = 0;
async function sharpTile(f: HTMLElement) {
  const path = f.dataset.path!, p = byPath.get(path), img = f.querySelector('img')!;
  // HEIC, TIFF and RAW keep their thumbnail (but for the best match): converting a screenful is slow, and each conversion is kept
  if (!p || p.video || (needsConvert(p.name) && !f.classList.contains('best'))) return;
  // the width at which the photo covers the tile, in real pixels, against the thumbnail's width (THUMB in worker.ts)
  const want = Math.min(p.w, Math.ceil(Math.max(f.offsetWidth, (f.offsetHeight * p.w) / p.h) * devicePixelRatio));
  if (want < p.w * Math.min(1, 512 / Math.max(p.w, p.h)) * 1.15) return;
  const b = await viewable(path);
  if (!b || !near.has(f)) return;
  const bmp = await createImageBitmap(b, { resizeWidth: want, resizeQuality: 'high' });
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  bmp.close();
  const url = URL.createObjectURL(await c.convertToBlob({ type: 'image/webp', quality: 0.9 }));
  if (!near.has(f)) return URL.revokeObjectURL(url);
  img.addEventListener('load', () => URL.revokeObjectURL(url), { once: true }); // a loaded image outlives its address
  img.src = url;
  f.dataset.sharp = '1';
}
function pump() {
  while (sharpBusy < 3 && waiting.length) {
    const f = waiting.shift()!;
    if (!near.has(f) || f.dataset.sharp) continue; // scrolled past while it waited
    sharpBusy++;
    sharpTile(f).catch(() => {}).finally(() => { sharpBusy--; pump(); });
  }
}
// ponytail: tiles more than a screen away go back to the thumbnail, so memory stays at about three screens of photos;
// scrolling back decodes again. Keep the scaled copies in a capped cache if that shows.
const sharpObs = new IntersectionObserver((es) => {
  for (const e of es) {
    const f = e.target as HTMLElement;
    if (e.isIntersecting) { near.add(f); waiting.push(f); continue; }
    near.delete(f);
    if (!f.isConnected) sharpObs.unobserve(f);
    else if (f.dataset.sharp) { delete f.dataset.sharp; f.querySelector('img')!.src = thumb(f.dataset.path!); }
  }
  pump();
}, { rootMargin: '100% 0px' });

function tile(p: Photo, i: number) {
  const f = el('figure', null, 'tile');
  f.dataset.path = p.path;
  f.dataset.i = String(i);
  f.tabIndex = 0;
  f.setAttribute('aria-label', `${p.video ? 'Video' : 'Photo'} ${p.name}, ${shortDate(p.taken)}`);
  f.style.cssText = `--k:${Math.min(i % PAGE, 18)}`;
  const img = new Image();
  img.src = thumb(p.path);
  img.alt = p.name;
  img.loading = 'lazy';
  img.decoding = 'async';
  f.append(img);
  if (hero && i === 0) {
    f.classList.add('best');
    f.append(el('span', 'Best match', 'badge'));
  }
  sharpObs.observe(f);
  if (keep.has(p.path)) f.append(el('span', 'Keep', 'badge'));
  if (p.video) f.append(el('span', `▶ ${clock(p.video.duration)}`, 'vid'));
  const chk = el('span', null, 'chk');
  chk.setAttribute('aria-hidden', 'true');
  // hover caption: place (when known) over the date; "Find similar" is a small round button
  const cap = el('figcaption', null, 'cap');
  const place = placeOf(p);
  if (place) cap.append(el('b', place));
  cap.append(el('span', shortDate(p.taken)));
  const sim = el('button', null, 'sim') as HTMLButtonElement;
  sim.type = 'button';
  sim.dataset.sim = p.path;
  sim.title = 'Find similar';
  sim.setAttribute('aria-label', `Find photos similar to ${p.name}`);
  sim.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V6.5A2.5 2.5 0 0 1 6.5 4H9M15 4h2.5A2.5 2.5 0 0 1 20 6.5V9M9 20H6.5A2.5 2.5 0 0 1 4 17.5V15"/><circle cx="11.5" cy="11.5" r="3.4"/><path d="M14 14l6 6"/></svg>';
  f.append(chk, sim, cap);
  if (picked.has(p.path)) f.classList.add('on');
  return f;
}
function renderGrid(more = false) {
  const g = $('grid');
  if (!more) { g.replaceChildren(); shown = 0; }
  const next = list.slice(shown, shown + Math.round(PAGE * Math.max(1, (across() / 4) ** 2))); // small photos: more of them fill a screen
  g.append(...next.map((p, j) => tile(p, shown + j)));
  shown += next.length;
  placeTiles();
  if (!more) paintScrub();
}
/**
 * Gives every tile drawn so far its place in the mosaic. Places already given stay, but for the last few photos, which
 * may move as more arrive. A list in date order is laid out a year at a time: each year begins on rows of its own, under
 * its number (as Google Photos does with dates), so two years never share a row.
 */
function placeTiles() {
  const g = $('grid'), years = $('years'), ts = g.children, n = ts.length, drawn = list.slice(0, n);
  const year = (p: Photo) => new Date(p.taken).getFullYear();
  // in date order (either way)? Then where each year begins; otherwise one section and no headings
  let up = true, down = true;
  for (let i = 1; i < list.length && (up || down); i++) { if (list[i].taken > list[i - 1].taken) down = false; else if (list[i].taken < list[i - 1].taken) up = false; }
  const byYear = n > 0 && (up || down) && !hero && !ranked;
  const starts = byYear ? drawn.flatMap((p, i) => (!i || year(p) !== year(drawn[i - 1]) ? [i] : [])) : [0];
  const { at, parts } = sections(drawn.map((p) => p.w / p.h >= 1.1), across(), hero, n === list.length, starts);
  // grid rows: a heading's row, then the section's rows (a half band is 2 rows). The rows of all sections but a last
  // one still growing are named in the template, because a heading's row has its own height (--yh)
  const row0: number[] = [];
  let row = 1, tracks = '';
  for (const p of parts) {
    if (byYear) { tracks += ' var(--yh)'; row++; }
    row0.push(row);
    if (p.height) tracks += ` repeat(${p.height * 2}, var(--cell))`;
    row += p.height * 2;
  }
  g.style.gridTemplateRows = years.style.gridTemplateRows = tracks.trim();
  for (let i = 0; i < n; i++) {
    // slots are 3 columns wide, and y counts half bands of 2 rows (mosaic.ts)
    const a = at[i], area = `${row0[a.s] + a.y * 2} / ${a.x * 3 + 1} / span ${a.h * 2} / span ${a.w * 3}`, t = ts[i] as HTMLElement;
    if (t.dataset.at !== area) { t.dataset.at = area; t.style.gridArea = area; }
  }
  const heads = byYear ? parts.map((p, k) => `${row0[k] - 1}:${year(drawn[p.from])}`).join() : '';
  if (years.dataset.heads !== heads) {
    years.dataset.heads = heads;
    years.replaceChildren(...(byYear ? parts : []).map((p, k) => { const h = el('b', String(year(drawn[p.from])), 'yr'); h.style.gridRow = String(row0[k] - 1); return h; }));
  }
}
/** Draws more of the list while its end is near the bottom of the window (`once`: one more page whatever). */
function fill(once = false) {
  while (shown < list.length && (once || $('more').getBoundingClientRect().top < innerHeight + 800)) { renderGrid(true); once = false; }
}
new IntersectionObserver((es) => { if (es[0].isIntersecting) fill(true); }, { rootMargin: '800px' }).observe($('more'));

/* ---------------- photo size: how many photos fit across ---------------- */
// The slider beside Select, Ctrl + wheel or a pinch over the photos, and the + and − keys (with or without Ctrl).
// The steps are numbers of columns (3 make a slot of the mosaic): 9 is three slots, so a big photo and a column beside
// it; 12 is the usual size; 48 is sixteen slots.
const COLS = [9, 12, 15, 18, 24, 36, 48], MCOLS = [6, 6, 9, 9, 12, 18, 24]; // windows over 900 px wide, and under
const narrow = matchMedia('(max-width:900px)');
let zoom = 1;
try { const z = COLS.indexOf(+(localStorage.getItem('lumen-size') ?? 12)); if (z >= 0) zoom = z; } catch { /* storage blocked */ }
const colsAt = (z: number): number | undefined => (narrow.matches ? MCOLS : COLS)[z];
const across = () => colsAt(zoom)! / 3; // the mosaic's slots: photos in a row, when all are upright
function applyZoom() {
  const cols = colsAt(zoom)!, n = across(), g = $('grid'), gap = n > 8 ? 3 : n > 4 ? 5 : 8;
  g.style.cssText = $('years').style.cssText = `--cols:${cols};--gap:${gap}px;--rad:${gap === 8 ? 10 : gap + 1}px`;
  placeTiles();
  g.classList.toggle('dense', (g.clientWidth || innerWidth) / n < 150); // too small for a caption
  $<HTMLInputElement>('zoom').value = String(COLS.length - 1 - zoom);
}
let pin: { t: HTMLElement; top: number; at: number } | undefined; // the photo setZoom holds still, where it was in the window, and the page's scroll then
/** Where a tile's top is in the window by layout alone: a tile just drawn is still sliding in, which its rectangle includes. */
const layTop = (t: HTMLElement) => { const g = $('grid'); return g.getBoundingClientRect().top + (t.offsetParent === g ? t.offsetTop : t.offsetTop - g.offsetTop); };
function setZoom(z: number) {
  const dir = Math.sign(z - zoom);
  if (!dir) return; // the slider let go where it was (without this the loop below never ends)
  while (colsAt(z) !== undefined && colsAt(z) === colsAt(zoom)) z += dir; // a narrow window has one step fewer
  if (colsAt(z) === undefined) return applyZoom();
  // The photo at the top of the window stays where it is. It is chosen once and kept for the changes that follow,
  // until the page is scrolled: choosing again after each step picked a slightly earlier photo every time (whichever
  // tile then lay across the top edge), so a few steps of the wheel crept up the library by rows.
  if (!pin || !pin.t.isConnected || Math.abs(scrollY - pin.at) > 1) {
    const ts = $('grid').children, a = firstBelow(TOP);
    let t = ts[a] as HTMLElement | undefined;
    // rather a photo that starts in the window than one that lies across its top edge
    for (let i = a; i < Math.min(ts.length, a + 40); i++) if (layTop(ts[i] as HTMLElement) >= TOP - 4) { t = ts[i] as HTMLElement; break; }
    pin = t && { t, top: layTop(t), at: 0 };
  }
  const larger = z < zoom;
  zoom = z;
  try { localStorage.setItem('lumen-size', String(COLS[z])); } catch { /* storage blocked */ }
  applyZoom();
  if (pin) {
    // with smaller photos the part of the list drawn so far can end above where the photo now is: draw on, then move
    for (let i = 0; i < 4; i++) {
      fill();
      const d = layTop(pin.t) - pin.top;
      if (Math.abs(d) < 1) break;
      scrollBy({ top: d, behavior: 'instant' });
    }
    pin.at = scrollY;
  }
  fill();
  // larger tiles want more of the original than they were given
  if (larger) { for (const f of near) { delete f.dataset.sharp; waiting.push(f); } pump(); }
  paintScrub();
}
applyZoom();
narrow.addEventListener('change', () => { applyZoom(); paintScrub(); });
$('zoom').oninput = () => setZoom(COLS.length - 1 - +$<HTMLInputElement>('zoom').value);
let wheeled = 0, wheelAt = 0;
window.addEventListener('wheel', (e: WheelEvent) => {
  if (!e.ctrlKey) return; // Ctrl + wheel; a pinch on a trackpad arrives as the same thing, in small steps
  // over the photos; and for the rest of a gesture that began there, wherever the pointer is: smaller photos can leave
  // the list ending above it, and the browser would then zoom the whole page instead
  const ours = (e.target as Element | null)?.closest?.('#grid') || Date.now() - wheelAt < 1000;
  if (!ours || body.view !== 'search' || document.querySelector('dialog:modal')) return;
  wheelAt = Date.now();
  e.preventDefault();
  wheeled += e.deltaY;
  if (Math.abs(wheeled) < 60) return;
  setZoom(zoom + Math.sign(wheeled));
  wheeled = 0;
}, { passive: false });

/* ---------------- the date strip at the right edge: when the photos on screen were taken, and a way to jump ---------------- */
// Shown for a list in date order (the library, a person, a search by date alone). It works like a scroll bar over the
// whole list, not over what is drawn so far: a place on the strip is a share of the photos, the years are marked where
// they begin, and the bubble names the month there.
const TOP = 84; // below the floating header
/** The first tile that reaches below y (tiles are in reading order, near enough for this). */
const firstBelow = (y: number) => {
  const t = $('grid').children;
  let lo = 0, hi = t.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (t[mid].getBoundingClientRect().bottom > y) hi = mid; else lo = mid + 1; }
  return lo;
};
/**
 * Brings photo i of the list to the top of the window.
 * ponytail: the grid is drawn up to there first, so a jump to the far end of 10,000 photos makes 10,000 tiles at once
 * (as scrolling there does, a page at a time). Drawing only the tiles near the window is the upgrade.
 */
function jumpTo(i: number) {
  i = Math.max(0, Math.min(list.length - 1, i));
  drawTo(i);
  const t = $('grid').children[i] as HTMLElement | undefined;
  if (!t) return;
  scrollBy({ top: layTop(t) - TOP, behavior: 'instant' });
  fill();
}
/**
 * Draws the list up to photo i and a dozen past it: a tile's place waits on the photos after it (LOOK in mosaic.ts),
 * so without them the tile a jump lands on moves when the next page arrives. A jump lands among these tiles at once,
 * so they skip the slide-in (mid-slide, during a drag, they flickered and their place was off by the slide).
 */
function drawTo(i: number) {
  const from = shown, ts = $('grid').children;
  while (shown < Math.min(list.length, i + 13)) renderGrid(true);
  for (let k = from; k < shown; k++) (ts[k] as HTMLElement).style.animation = 'none';
}
/**
 * A place on the strip, as a scroll bar means it: the photo that share of the way through the list, shown that share
 * of the way down the window. So the head of the strip is the first photo at the top and its foot the last photo at
 * the bottom, however many photos a screen holds there (years of one or two photos take more room than full ones:
 * counting on the same number everywhere left the foot of the strip short of the end).
 * Tiles are not in strict top-to-bottom order (the mosaic brings a photo forward to fill a band and stacks small ones
 * in pairs), so going by photo i's own top made a drag shake back and forth by up to a band. Instead the place is a
 * curve through the tops where each lower row begins, straight between them: it only goes down as f grows, smoothly.
 */
function jumpToShare(f: number) {
  const n = list.length, x = f * (n - 1);
  drawTo(Math.ceil(x));
  const g = $('grid'), ts = g.children as HTMLCollectionOf<HTMLElement>;
  if (!ts.length) return;
  let a = 0, y = ts[0].offsetTop; // offsetTop: by layout, whatever is still sliding in
  for (let k = 1; k < ts.length; k++) {
    const yk = ts[k].offsetTop;
    if (yk <= y + 1) continue;
    if (k > x) { y += ((x - a) / (k - a)) * (yk - y); break; }
    a = k; y = yk;
  }
  // the room left below a band of upright tiles (one size for every photo: a tile's own height also shook the page)
  const gap = parseFloat(getComputedStyle(g).rowGap) || 0, cols = colsAt(zoom)!;
  const band = ((g.clientWidth - (cols - 1) * gap) / cols) * 4 + 3 * gap;
  const top = layTop(ts[0]) - ts[0].offsetTop + y; // in the window
  scrollBy({ top: top - (TOP + f * Math.max(0, innerHeight - TOP - band - 16)), behavior: 'instant' });
  fill();
}
const sc = $('scrub'), scAt = $('scrub-at'), scTip = $('scrub-tip');
let dated = false, seen = PAGE, held = false; // held: the pointer is on the strip, which then shows where the pointer is
const monthYear = (t: number) => new Date(t).toLocaleDateString('en', { month: 'short', year: 'numeric' });
const scPlace = (f: number) => {
  const p = list[Math.round(f * (list.length - 1))];
  scAt.style.top = `${f * 100}%`;
  if (p) { scTip.textContent = monthYear(p.taken); sc.setAttribute('aria-valuetext', scTip.textContent); }
  sc.setAttribute('aria-valuenow', String(Math.round(f * 100)));
};
/** Moves the strip's marker to where the photos on screen are in the list: 0 at the first photo, 1 with the last in view. */
function trackScrub() {
  const g = $('grid').getBoundingClientRect();
  // only with the photos filling the window: over the heading its years would lie on the buttons
  sc.hidden = !(dated && g.top < TOP + 60 && g.bottom > innerHeight / 2);
  if (sc.hidden || held) return;
  const a = firstBelow(TOP);
  seen = Math.max(1, firstBelow(innerHeight) - a);
  scPlace(Math.min(1, a / Math.max(1, list.length - seen)));
}
/** The strip for a new list (or a new window height): whether it applies, and where the years begin. */
function paintScrub() {
  const n = list.length, t = (i: number) => list[i].taken;
  let up = true, down = true;
  for (let i = 1; i < n; i++) { if (t(i) > t(i - 1)) down = false; else if (t(i) < t(i - 1)) up = false; }
  dated = n >= 40 && (up || down) && monthYear(t(0)) !== monthYear(t(n - 1));
  sc.querySelectorAll('.scrub-y').forEach((x) => x.remove());
  if (dated) {
    sc.hidden = false; // to measure it
    // years where they begin; a library within one year gets its months
    const years = new Date(t(0)).getFullYear() !== new Date(t(n - 1)).getFullYear(), h = sc.clientHeight;
    let last = '', y0 = -99;
    for (let i = 0; i < n; i++) {
      const d = new Date(t(i)), text = years ? String(d.getFullYear()) : d.toLocaleDateString('en', { month: 'short' });
      if (text === last) continue;
      last = text;
      if ((i / n) * h - y0 < 26) continue; // no room: a year of few photos goes unnamed
      y0 = (i / n) * h;
      const mark = el('span', text, 'scrub-y');
      mark.style.top = `${(i / n) * 100}%`;
      mark.dataset.i = String(i);
      sc.append(mark);
    }
  }
  trackScrub();
}
let scF = -1;
const scGo = (e: PointerEvent) => {
  const box = sc.getBoundingClientRect(), f = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height));
  held = true;
  scPlace(f);
  if (!sc.classList.contains('drag')) return;
  if (scF < 0) requestAnimationFrame(() => { jumpToShare(scF); scF = -1; }); // one jump a frame
  scF = f;
};
sc.addEventListener('pointerdown', (e) => { e.preventDefault(); sc.setPointerCapture(e.pointerId); sc.classList.add('drag'); scGo(e); });
sc.addEventListener('pointermove', scGo);
sc.addEventListener('pointerup', () => sc.classList.remove('drag'));
sc.addEventListener('pointercancel', () => sc.classList.remove('drag'));
sc.addEventListener('pointerleave', () => { if (!sc.classList.contains('drag')) { held = false; trackScrub(); } });
// arrow keys: the next and the previous year
sc.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const a = firstBelow(TOP), marks = [...sc.querySelectorAll<HTMLElement>('.scrub-y')].map((x) => +x.dataset.i!);
  const to = e.key === 'ArrowDown' ? marks.find((i) => i > a) : marks.reverse().find((i) => i < a);
  if (to !== undefined) jumpTo(to);
});
let scTimer = 0, scTick = false;
addEventListener('scroll', () => {
  if (scTick) return;
  scTick = true;
  requestAnimationFrame(() => {
    scTick = false;
    trackScrub();
    if (sc.hidden) return;
    sc.classList.add('live'); // seen while the page moves, and a moment after
    clearTimeout(scTimer);
    scTimer = window.setTimeout(() => sc.classList.remove('live'), 1500);
  });
}, { passive: true });
addEventListener('resize', () => { applyZoom(); paintScrub(); });
// broad searches ("people", "terminal") match more photos than the cutoff keeps: add the next closest ones on request
$('show-more').onclick = () => {
  list.push(...rest.splice(0, PAGE));
  while (shown < list.length) renderGrid(true);
  $('res-h').firstChild!.textContent = `${fmt(list.length)} results `;
  $('more-row').hidden = !rest.length;
};

/* ---------------- select mode (Select button, top right of the results) ---------------- */
const picked = new Set<string>();
const selecting = () => 'select' in document.body.dataset;
const paintSel = () => {
  document.querySelectorAll<HTMLElement>('.tile').forEach((t) => t.classList.toggle('on', picked.has(t.dataset.path!)));
  $('selbar').hidden = !picked.size;
  $('sel-n').textContent = `${picked.size} selected`;
};
function select(on: boolean) {
  if (!on) picked.clear();
  document.body.toggleAttribute('data-select', on);
  $('sel-toggle').setAttribute('aria-pressed', String(on));
  $('sel-toggle').textContent = on ? 'Cancel' : 'Select';
  paintSel();
}
$('sel-toggle').onclick = () => select(!selecting());
$('sel-clear').onclick = () => select(false);

/* keyboard in the grid: arrows move between photos, Enter opens one, Space selects it in select mode */
$('grid').addEventListener('keydown', (e) => {
  const t = (e.target as Element).closest<HTMLElement>('.tile');
  if (!t || e.target !== t) return;
  const tiles = [...$('grid').children] as HTMLElement[], i = tiles.indexOf(t);
  const go = (n: HTMLElement | undefined) => { if (n) { n.focus(); n.scrollIntoView({ block: 'nearest', behavior: calm.matches ? 'auto' : 'smooth' }); } };
  const vertical = (dir: 1 | -1) => {
    const r = t.getBoundingClientRect(), cx = r.left + r.width / 2;
    const row = tiles.filter((x) => { const q = x.getBoundingClientRect(); return dir > 0 ? q.top >= r.bottom - 2 : q.bottom <= r.top + 2; });
    const near = dir > 0 ? Math.min(...row.map((x) => x.getBoundingClientRect().top)) : Math.max(...row.map((x) => x.getBoundingClientRect().bottom));
    const band = row.filter((x) => Math.abs((dir > 0 ? x.getBoundingClientRect().top : x.getBoundingClientRect().bottom) - near) < 4);
    return band.sort((a, b) => Math.abs(a.getBoundingClientRect().left + a.offsetWidth / 2 - cx) - Math.abs(b.getBoundingClientRect().left + b.offsetWidth / 2 - cx))[0];
  };
  if (e.key === 'ArrowRight') go(tiles[i + 1]);
  else if (e.key === 'ArrowLeft') go(tiles[i - 1]);
  else if (e.key === 'ArrowDown') go(vertical(1));
  else if (e.key === 'ArrowUp') go(vertical(-1));
  else if (e.key === 'Enter') t.click();
  else if (e.key === ' ' && selecting()) t.click();
  else return;
  e.preventDefault();
});

$('grid').addEventListener('click', (e) => {
  const t = (e.target as Element).closest<HTMLElement>('.tile');
  if (!t) return;
  const sim = (e.target as Element).closest<HTMLElement>('[data-sim]');
  if (sim && !selecting()) return runMode({ kind: 'similar', path: sim.dataset.sim! });
  if (selecting()) { const p = t.dataset.path!; picked.has(p) ? picked.delete(p) : picked.add(p); play('tick'); return paintSel(); }
  openViewer(+t.dataset.i!);
});

const originals = async (paths: string[]) => {
  const files = await Promise.all(paths.map((p) => original(p).catch(() => undefined)));
  if (files.some((f) => !f)) { toast('Lumen needs your OK to read this folder again: choose “Allow folder access” at the top.'); return; }
  return files as File[];
};
const exportPaths = async (name: string, paths: string[]) => {
  const files = await originals(paths);
  if (!files) return;
  try { toast(await exportFolder(name, files)); }
  catch (e) { if ((e as Error).name !== 'AbortError') toast(`Export failed: ${(e as Error).message}`); }
};
/* sharing removes where a photo was taken, unless the user turns that off */
let stripLoc = true;
try { stripLoc = localStorage.getItem('lumen-strip') !== 'off'; } catch { /* storage blocked */ }
$<HTMLInputElement>('strip-loc').checked = stripLoc;
$('strip-loc').onchange = () => {
  stripLoc = $<HTMLInputElement>('strip-loc').checked;
  try { localStorage.setItem('lumen-strip', stripLoc ? 'on' : 'off'); } catch { /* storage blocked */ }
};
const sharePaths = async (paths: string[]) => {
  let files = await originals(paths);
  if (!files) return;
  if (stripLoc) files = await Promise.all(files.map((f) => withoutLocation(f).catch(() => f)));
  const r = await share(files, '');
  if (r) toast(r);
};
$('sel-share').onclick = () => sharePaths([...picked]);
$('sel-export').onclick = () => {
  const t = [...picked].map((p) => byPath.get(p)!.taken);
  exportPaths(`Lumen · ${dateRange(Math.min(...t), Math.max(...t))}`, [...picked]);
};
$('sel-album').onclick = () => albumDialog([...picked]);
document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('[data-make]');
  if (b && picked.size) compose([...picked], b.dataset.make as 'story' | 'post');
});

/* ---------------- albums ---------------- */
let albumTarget: string[] = [];
let smartQuery: string | undefined;
function albumDialog(paths: string[], query?: string) {
  albumTarget = paths;
  smartQuery = query;
  $('alb-title').textContent = query ? 'Save as smart album' : 'Add to album';
  $('alb-hint').hidden = !query;
  // a collection that missed these photos can be given them: every collection there is, but the ones removed
  $('alb-coll-row').hidden = !!query;
  $<HTMLSelectElement>('alb-coll').replaceChildren(new Option('Choose a collection…', ''), ...LABELS.map(([n]) => n).filter((n) => !collFix.hidden.includes(n)).sort().map((n) => new Option(n)));
  const list = $('alb-list');
  list.replaceChildren(...(query ? [] : albums.filter((a) => !a.query)).map((a) => {
    const b = el('button') as HTMLButtonElement;
    b.type = 'button';
    b.dataset.album = a.id;
    b.append(el('b', a.name), el('span', mediaN(a.paths.map((x) => byPath.get(x)))));
    return b;
  }));
  list.hidden = !list.children.length;
  $<HTMLInputElement>('alb-name').value = query ? query.charAt(0).toUpperCase() + query.slice(1) : '';
  $('alb-new').textContent = query ? 'Save smart album' : 'Create album';
  $<HTMLDialogElement>('albdlg').showModal();
}
async function addToAlbum(a: Album, paths: string[]) {
  a.paths = [...new Set([...a.paths, ...paths])];
  await db.putAlbum(a);
  if (!albums.includes(a)) albums.push(a);
  insightsDirty = true;
  autoSaveIndex(); // saved index files carry albums too
  toast(`Added ${photosN(paths.length)} to “${a.name}”.`);
  play('land');
  select(false);
}
// Enter in a small dialog's text box presses its main button. Left to the browser, Enter presses the form's first
// button, which is Cancel: a typed name was thrown away ("Who is this?") or a new album never made ("Add to album").
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (e.key !== 'Enter' || e.isComposing || !(t instanceof HTMLInputElement) || !/^(text|search|)$/.test(t.type)) return;
  const pri = t.form?.closest('dialog.mini') && t.form.querySelector<HTMLButtonElement>('button.pri');
  if (!pri || pri.disabled || pri.hidden) return;
  e.preventDefault();
  t.form!.requestSubmit(pri);
});
$('alb-list').addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('[data-album]');
  if (!b) return;
  $<HTMLDialogElement>('albdlg').close();
  addToAlbum(albums.find((a) => a.id === b.dataset.album)!, albumTarget);
});
$('alb-form').addEventListener('submit', (e) => {
  const sub = (e as SubmitEvent).submitter as HTMLButtonElement | null;
  if (sub?.value !== 'new') return;
  const name = $<HTMLInputElement>('alb-name').value.trim();
  if (!name) { e.preventDefault(); $('alb-name').focus(); return; }
  if (smartQuery) {
    const a: Album = { id: crypto.randomUUID(), name, paths: [], created: Date.now(), query: smartQuery };
    albums.push(a);
    insightsDirty = true;
    db.putAlbum(a).then(() => { toast(`Saved the smart album “${name}”. It updates as new photos are indexed.`); play('land'); autoSaveIndex(); });
    return;
  }
  addToAlbum({ id: crypto.randomUUID(), name, paths: [], created: Date.now() }, albumTarget);
});
$('smart-save').onclick = () => { if (mode.kind === 'search') albumDialog([], mode.q); };
$('dup-move').onclick = () => moveExtras([...picked]);
$('alb-export').onclick = () => {
  if (mode.kind !== 'album') return;
  const a = albums.find((x) => x.id === (mode as { id: string }).id)!;
  exportPaths(a.name, list.map((p) => p.path));
};
$('alb-delete').onclick = async () => {
  if (mode.kind !== 'album') return;
  const a = albums.find((x) => x.id === (mode as { id: string }).id)!;
  if (!confirm(`Delete the album “${a.name}”? The photos themselves are not affected.`)) return;
  await db.deleteAlbum(a.id);
  albums = albums.filter((x) => x !== a);
  await db.setMeta('albums-deleted', [...((await db.getMeta<string[]>('albums-deleted')) ?? []), a.id].slice(-200));
  autoSaveIndex();
  insightsDirty = true;
  runMode({ kind: 'library' });
};

/* ---------------- viewer (photos and videos) ---------------- */
const viewer = $<HTMLDialogElement>('viewer');
const vVideo = $<HTMLVideoElement>('vw-video');
let vAt = 0, vUrl = '';
const dropMedia = () => { vVideo.pause(); vVideo.removeAttribute('src'); vVideo.load(); if (vUrl) { URL.revokeObjectURL(vUrl); vUrl = ''; } };
const vMeta = (p: Photo) => {
  $('vw-meta').textContent = [longDate(p.taken), p.lat != null && p.lon != null ? placeLabel(p.lat, p.lon) : '', peopleOf(p).length ? `With ${peopleOf(p).join(', ')}` : '', p.video ? clock(p.video.duration) : `${p.w} × ${p.h}`, p.camera, folderOf(p.path)?.name]
    .filter(Boolean).join(' · ');
};
/**
 * Where a video opens: in a person's list, the first still their face is in; in a search, the first still whose text
 * says the words searched for, else the still that looks most like them; otherwise its start.
 */
function videoStart(p: Photo) {
  const v = p.video!;
  if (mode.kind === 'person') { const id = mode.id; return p.faces?.find((f) => f.person === id)?.t; }
  const words = mode.kind === 'search' ? readQuery(mode.q).text : '', k = words ? textFrame(p, words) : -1;
  if (k >= 0) return v.times[k];
  return lastQ && v.times[bestFrame(p, lastQ)];
}
async function openViewer(i: number) {
  vAt = (i + list.length) % list.length;
  const p = list[vAt], img = $<HTMLImageElement>('vw-img');
  dropMedia();
  zoomTo(1);
  img.hidden = false;
  vVideo.hidden = true;
  img.src = thumb(p.path);
  img.alt = p.name;
  $('vw-name').textContent = p.name;
  vMeta(p);
  $('vw-story').hidden = !!p.video;
  if (!calm.matches) img.animate([{ opacity: 0.35, transform: 'scale(.985)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.32,.72,0,1)' });
  if (!viewer.open) { viewer.showModal(); shutter(); play('open'); }
  if (p.video) {
    const file = await original(p.path).catch(() => undefined);
    if (!file || list[vAt] !== p) return;
    vUrl = URL.createObjectURL(file);
    vVideo.src = vUrl;
    vVideo.currentTime = videoStart(p) || 0;
    vVideo.hidden = false;
    img.hidden = true;
    return;
  }
  const b = await viewable(p.path);
  if (b && list[vAt] === p) { vUrl = URL.createObjectURL(b); img.src = vUrl; }
}
viewer.addEventListener('click', (e) => {
  const n = (e.target as Element).closest<HTMLElement>('[data-nav]');
  if (n) openViewer(vAt + +n.dataset.nav!);
});
viewer.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).tagName === 'VIDEO' && e.key === ' ') return;
  const k = e.key.toLowerCase();
  if (k === 'arrowright') openViewer(vAt + 1);
  else if (k === 'arrowleft') openViewer(vAt - 1);
  else if (k === 'f') $('vw-sim').click();
  else if (k === 'a') $('vw-album').click();
  else if (k === 's' && !list[vAt]?.video) $('vw-story').click();
  else if (k === '+' || k === '=') zoomTo(vz * 1.5, 0, 0, true);
  else if (k === '-') zoomTo(vz / 1.5, 0, 0, true);
  else if (k === '0') zoomTo(1, 0, 0, true);
  else return;
  e.preventDefault();
});
viewer.addEventListener('close', dropMedia);

/* zoom: the wheel (or a pinch on a trackpad) zooms at the pointer, a click zooms in and back out, a drag moves the
   zoomed photo; + − 0 on the keyboard. The photo is an <img> under a CSS transform, so the original's pixels show. */
const vImg = $<HTMLImageElement>('vw-img'), vStage = vImg.parentElement!;
let vz = 1, vx = 0, vy = 0;
/** Zooms to `z` (1 = fitted), keeping the point (cx, cy), measured from the photo's centre, where it is. */
function zoomTo(z: number, cx = 0, cy = 0, ease = false) {
  z = Math.min(8, Math.max(1, z));
  vx = cx - (cx - vx) * (z / vz);
  vy = cy - (cy - vy) * (z / vz);
  vz = z;
  place(ease);
}
function place(ease = false) {
  // the photo's edge never comes inside the stage's
  const mx = Math.max(0, (vImg.offsetWidth * vz - vStage.clientWidth) / 2), my = Math.max(0, (vImg.offsetHeight * vz - vStage.clientHeight) / 2);
  vx = Math.min(mx, Math.max(-mx, vx));
  vy = Math.min(my, Math.max(-my, vy));
  vImg.classList.toggle('ease', ease);
  vImg.classList.toggle('zoomed', vz > 1);
  vImg.style.transform = vz === 1 ? '' : `translate(${vx}px,${vy}px) scale(${vz})`;
}
const fromCentre = (e: MouseEvent): [number, number] => {
  const r = vStage.getBoundingClientRect();
  return [e.clientX - r.left - vImg.offsetLeft - vImg.offsetWidth / 2, e.clientY - r.top - vImg.offsetTop - vImg.offsetHeight / 2];
};
vStage.addEventListener('wheel', (e) => {
  if (vImg.hidden) return;
  e.preventDefault();
  const d = e.deltaMode ? e.deltaY * 33 : e.deltaY; // lines → pixels
  zoomTo(vz * Math.exp(-d * (e.ctrlKey ? 0.01 : 0.002)), ...fromCentre(e));
}, { passive: false });
let grab: { x: number; y: number; far: number } | undefined;
vImg.onpointerdown = (e) => { if (!e.button) { grab = { x: e.clientX, y: e.clientY, far: 0 }; vImg.setPointerCapture(e.pointerId); } };
vImg.onpointermove = (e) => {
  if (!grab) return;
  const dx = e.clientX - grab.x, dy = e.clientY - grab.y;
  grab.far += Math.abs(dx) + Math.abs(dy);
  grab.x = e.clientX;
  grab.y = e.clientY;
  if (vz > 1) { vx += dx; vy += dy; place(); }
};
vImg.onpointerup = (e) => {
  const g = grab;
  grab = undefined;
  if (g && g.far < 5) zoomTo(vz > 1 ? 1 : 2.5, ...(vz > 1 ? [0, 0] as [number, number] : fromCentre(e)), true); // a click, not a drag
};
vImg.onpointercancel = () => { grab = undefined; };

const vPath = () => list[vAt].path;
$('vw-close').onclick = () => viewer.close();
$('vw-sim').onclick = () => { viewer.close(); runMode({ kind: 'similar', path: vPath() }); };
$('vw-album').onclick = () => albumDialog([vPath()]);
$('vw-where').onclick = () => whereDialog([vPath()]);
$('sel-where').onclick = () => whereDialog([...picked]);

/* ---------------- set place: where photos without location data (screenshots, scans, downloads) were taken ---------------- */
// Kept in the index (and its .lumen-index file), never written into the photo file itself.
let whereTarget: string[] = [];
const where = $<HTMLDialogElement>('where');
function whereDialog(paths: string[]) {
  whereTarget = paths;
  const had = paths.filter((x) => byPath.get(x)?.lat != null).length;
  $('where-hint').textContent = [
    paths.length > 1 ? `For ${photosN(paths.length)}.` : '',
    had ? `${had === paths.length ? (paths.length > 1 ? 'They have' : 'It has') : `${fmt(had)} of them have`} a place already; this replaces it.` : '',
    'Kept on this device: the photo file itself is not changed.',
  ].filter(Boolean).join(' ');
  const q = $<HTMLInputElement>('where-q');
  q.value = '';
  whereList();
  where.showModal();
  q.focus();
}
function whereList() {
  const q = $<HTMLInputElement>('where-q').value;
  $('where-list').replaceChildren(...(gaz?.search(q) ?? []).map((c) => {
    const b = el('button') as HTMLButtonElement;
    b.type = 'button';
    b.append(el('b', c[0]), el('span', country(c[1])));
    b.onclick = () => setPlace(c[2], c[3], `${c[0]}, ${country(c[1])}`);
    return b;
  }));
}
$('where-q').oninput = whereList;
$('where-q').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('where-list').querySelector<HTMLButtonElement>('button')?.click(); } };
async function setPlace(lat: number, lon: number, label: string) {
  where.close();
  for (const path of whereTarget) {
    const p = byPath.get(path);
    if (!p) continue;
    p.lat = lat; p.lon = lon;
    placeCache.delete(path);
    await db.putPhoto(p);
  }
  insightsDirty = true;
  autoSaveIndex();
  if (viewer.open) vMeta(list[vAt]);
  play('land');
  toast(`${whereTarget.length > 1 ? photosN(whereTarget.length) : 'Photo'} placed in ${label}.`);
}
$('vw-story').onclick = () => compose([vPath()], 'story');
$('vw-share').onclick = () => sharePaths([vPath()]);

/* ---------------- people: the faces in the photos, grouped, and named by the user ---------------- */
// Off until the user turns it on (Insights → People): it downloads a 39 MB model once and scans every photo, in the
// background, after indexing. Faces are found and described in the worker (faces.ts says how), then grouped here.
// Nothing knows who anyone is: a group is "a person" with no name until the user types one, and the name then works
// in search like the names from a Google Takeout export. Turning it off deletes every face and name.
let facesOn = false;
try { facesOn = localStorage.getItem('lumen-faces') === 'on'; } catch { /* storage blocked */ }
let people: Person[] = [];
let apart: string[] = []; // pairs the user said are two people (meta 'people-apart'): never merged, never asked about again
const PEOPLE_MIN = 3; // a face seen in fewer photos stays off the People list until it has a name (passers-by)
/** After faces or names changed: which names each photo carries, and the People list. */
function indexPeople() {
  const name = new Map(people.filter((p) => p.name).map((p) => [p.id, p.name!]));
  faceNames.clear();
  if (name.size) for (const p of photos) {
    const ns = [...new Set((p.faces ?? []).map((f) => name.get(f.person ?? '')).filter((n): n is string => !!n))];
    if (ns.length) faceNames.set(p.path, ns);
  }
  everyone = undefined;
  thingsFor = -1;
  insightsDirty = true;
  if (currentView === 'insights') renderInsights();
}
/** Groups the faces that have no person yet, and saves what changed. */
async function regroup() {
  const dated = [...photos].sort((a, b) => a.taken - b.taken), before = dated.map((p) => p.faces?.map((f) => f.person).join());
  const r = group(dated.flatMap((p) => p.faces ?? []), people, () => `p${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`, undefined, undefined, apart);
  apart = r.apart;
  await db.setMeta('people-apart', apart);
  for (const [i, p] of dated.entries()) if (p.faces?.map((f) => f.person).join() !== before[i]) await db.putPhoto(p);
  // a person whose photos are all gone is forgotten, unless the user named them
  const seen = new Set(photos.flatMap((p) => p.faces?.map((f) => f.person) ?? []));
  people = r.people.filter((p) => p.name || seen.has(p.id));
  await db.setMeta('people', people);
  if (mode.kind === 'person' && r.merged.has(mode.id)) mode = { kind: 'person', id: r.merged.get(mode.id)! };
  indexPeople();
}
let facing: Promise<void> = Promise.resolve();
/** Finds the faces in photos not scanned yet, in the background (after indexing; one run at a time), then groups them. */
const findFaces = () => (facing = facing.catch(() => {}).then(async () => {
  if (!facesOn) return;
  // a video is scanned in every still, taken from the original at full size, so it waits until its folder is open
  // (its thumbnail is one still of many). A video whose stills were dropped (an upgrade) waits to be indexed again.
  const stills = photos.filter((p) => !p.video && p.fv !== FACE_V);
  const videos = photos.filter((p) => p.video && p.fv !== FACE_V && p.video.times.length && openers.has(p.path));
  const all = stills.length + videos.length;
  if (!all) return;
  const quiet = () => !job.total && !reading;
  const say = (i: number) => { if (quiet()) { $('bg-idx').hidden = false; $('bg-pause').hidden = true; $('bg-txt').textContent = `Finding faces ${fmt(i)} of ${fmt(all)}`; } };
  const store = async (p: Photo, faces: Face[]) => { if (byPath.get(p.path) !== p) return; p.faces = faces; p.fv = FACE_V; await db.putPhoto(p); };
  try {
    for (let i = 0; i < stills.length && facesOn && !job.total; i += 8) { // indexing first: finish() starts this again
      say(i);
      const batch = stills.slice(i, i + 8);
      // the original where its folder is open (small faces need its detail), else the thumbnail
      const found = await ask<Face[][]>({ type: 'faces', images: await Promise.all(batch.map(async (p) => (await viewable(p.path)) ?? p.thumb)) });
      for (const [k, p] of batch.entries()) await store(p, found[k]);
      if (i % 200 === 192) await regroup(); // people appear while a large library is still being scanned
    }
    for (const [i, p] of videos.entries()) {
      if (!facesOn || job.total) break;
      say(stills.length + i);
      const file = await original(p.path).catch(() => undefined);
      if (!file) continue; // the folder needs the user's OK again: tried on a later visit
      let shots: Awaited<ReturnType<typeof videoFrames>> | undefined;
      try { shots = await videoFrames(file, p.video!.times, BIG_FRAME); } catch { /* cannot be played: no faces */ }
      const found = shots ? await ask<Face[][]>({ type: 'faces', images: shots.blobs }) : [];
      await store(p, oneEach(found.flatMap((fs, k) => fs.map((f) => ({ ...f, t: shots!.times[k] })))));
      if (i % 25 === 24) await regroup();
    }
  } finally { if (quiet()) $('bg-idx').hidden = true; }
  if (facesOn) await regroup();
}));
async function setFaces(on: boolean) {
  if (!on && !confirm('Turn off people?\n\nLumen forgets every face it found and every name you gave. Your photos are not touched.')) return;
  facesOn = on;
  try { localStorage.setItem('lumen-faces', on ? 'on' : 'off'); } catch { /* storage blocked */ }
  if (on) {
    toast('Finding people. Lumen downloads a small model once (39 MB), then looks through your photos in the background.', 7000);
    insightsDirty = true;
    renderInsights();
    findFaces().catch((e) => toast(friendly((e as Error).message)));
    return;
  }
  await facing.catch(() => {});
  for (const p of photos) if (p.faces || p.fv) { delete p.faces; delete p.fv; await db.putPhoto(p); }
  people = [];
  apart = [];
  await db.setMeta('people', people);
  await db.setMeta('people-apart', apart);
  indexPeople();
  if (mode.kind === 'person') runMode({ kind: 'library' });
  toast('People is off. Every face and name was deleted.');
}
/** What a person is in, as words: "7 photos and 1 video". */
const theirN = (id: string) => mediaN(photos.filter((p) => p.faces?.some((f) => f.person === id)));
/** How many photos each person is in. */
function peopleCounts() {
  const n = new Map<string, number>();
  for (const p of photos) for (const id of new Set(p.faces?.map((f) => f.person))) if (id) n.set(id, (n.get(id) ?? 0) + 1);
  return n;
}
/**
 * A person's picture: their clearest face, cut from its photo's thumbnail. A face in a video is cut from its own still,
 * taken from the original, so one is used only when the person is in no photo and the video's folder is open.
 */
const avatars = new Map<string, Promise<string>>();
function avatar(id: string) {
  let best: { p: Photo; f: Face; q: number } | undefined;
  for (const p of photos) for (const f of p.faces ?? []) {
    if (f.person !== id || (f.t != null && !openers.has(p.path))) continue;
    const q = (f.t == null ? 1e9 : 0) + f.score * Math.min(f.box[2] * p.w, f.box[3] * p.h);
    if (!best || q > best.q) best = { p, f, q };
  }
  if (!best) return Promise.resolve('');
  const { p, f: { box, t } } = best, key = `${id}|${p.path}|${t ?? ''}`;
  let u = avatars.get(key);
  if (!u) avatars.set(key, (u = (async () => {
    const bmp = await createImageBitmap(t == null ? p.thumb : (await videoFrames((await original(p.path))!, [t])).blobs[0]);
    // a square 1.7 times the face, so hair and chin are in; kept inside the photo
    const side = Math.min(bmp.width, bmp.height, Math.max(box[2] * bmp.width, box[3] * bmp.height) * 1.7);
    const x = Math.max(0, Math.min(bmp.width - side, (box[0] + box[2] / 2) * bmp.width - side / 2));
    const y = Math.max(0, Math.min(bmp.height - side, (box[1] + box[3] / 2) * bmp.height - side / 2));
    const c = new OffscreenCanvas(192, 192);
    c.getContext('2d')!.drawImage(bmp, x, y, side, side, 0, 0, 192, 192);
    bmp.close();
    return URL.createObjectURL(await c.convertToBlob({ type: 'image/webp', quality: 0.85 }));
  })().catch(() => '')));
  return u;
}
/** One person's faces all become another's (the user said they are one person, or gave both the same name). */
async function joinPeople(from: string, to: string) {
  for (const p of photos) if (p.faces?.some((f) => f.person === from)) { for (const f of p.faces) if (f.person === from) f.person = to; await db.putPhoto(p); }
  people = people.filter((x) => x.id !== from);
  // whoever the one that is gone was not, the other is not either
  apart = [...new Set(apart.map((k) => k.split('|').map((id) => (id === from ? to : id))).filter(([a, b]) => a !== b).map(([a, b]) => pairKey(a, b)))];
  await db.setMeta('people-apart', apart);
  await db.setMeta('people', people);
}
/* "Same person?": two people whose faces are close, but not close enough to put together unasked. One question at a time. */
let askAt = ASK;
const unsure = new Set<string>(); // "Not sure": not asked again until the page is opened again
function renderSame(listed: Person[], n: Map<string, number>) {
  const box = $('same');
  const q = maybeSame(photos.flatMap((p) => p.faces ?? []), people, new Set(listed.map((p) => p.id)), apart, askAt).find((x) => !unsure.has(pairKey(x.a, x.b)));
  box.hidden = !q;
  if (!q) return;
  const face = (id: string) => {
    const f = el('figure'), img = new Image(), name = people.find((p) => p.id === id)?.name;
    img.alt = name ?? 'A person with no name yet';
    avatar(id).then((u) => { if (u) img.src = u; });
    f.append(img, el('figcaption', name ?? theirN(id)));
    return f;
  };
  const btn = (text: string, cls: string, act: () => Promise<unknown> | void) => {
    const b = el('button', text, cls) as HTMLButtonElement;
    b.type = 'button';
    b.onclick = async () => { box.querySelectorAll('button').forEach((x) => (x.disabled = true)); await act(); };
    return b;
  };
  const key = pairKey(q.a, q.b), named = (id: string) => +!!people.find((p) => p.id === id)?.name;
  // the named one stays, else the one in more photos
  const [to, from] = (named(q.b) - named(q.a) || (n.get(q.b) ?? 0) - (n.get(q.a) ?? 0)) > 0 ? [q.b, q.a] : [q.a, q.b];
  const text = el('div', null, 'same-t'), faces = el('div', null, 'same-f'), acts = el('div', null, 'same-a');
  text.append(el('b', 'Same person?'), el('span', 'Lumen is not sure about these two.', 'meta'));
  faces.append(face(to), face(from));
  acts.append(
    btn('Same person', 'btn pri', async () => { await joinPeople(from, to); play('land'); indexPeople(); }),
    btn('Different people', 'btn', async () => { apart.push(key); await db.setMeta('people-apart', apart); play('tick'); renderPeople(); }),
    btn('Not sure', 'btn quiet', () => { unsure.add(key); renderPeople(); }),
  );
  box.replaceChildren(text, faces, acts);
}
function renderPeople() {
  const box = $('people'), n = peopleCounts(), scanned = photos.filter((p) => p.fv === FACE_V || (p.video && !openers.has(p.path))).length; // a video is scanned only while its folder is open
  $('people-off').hidden = facesOn;
  $('people-stop').hidden = !facesOn;
  box.hidden = !facesOn;
  if (!facesOn) { $('people-n').textContent = 'Off'; $('same').hidden = true; return; }
  const list = people.filter((p) => p.name || (n.get(p.id) ?? 0) >= PEOPLE_MIN).sort((a, b) => +!!b.name - +!!a.name || (n.get(b.id) ?? 0) - (n.get(a.id) ?? 0));
  renderSame(list, n);
  $('people-n').textContent = scanned < photos.length ? `Looked through ${fmt(scanned)} of ${photosN(photos.length)}` : `${fmt(list.length)} ${list.length === 1 ? 'person' : 'people'}`;
  box.replaceChildren(...list.slice(0, 60).map((p) => {
    const b = el('button', null, 'person') as HTMLButtonElement, img = new Image();
    b.type = 'button';
    img.alt = '';
    avatar(p.id).then((u) => { if (u) img.src = u; });
    b.append(img, el('b', p.name ?? 'Add a name', p.name ? '' : 'unnamed'), el('span', theirN(p.id), 'meta'));
    b.onclick = () => { setView('search'); runMode({ kind: 'person', id: p.id }); };
    return b;
  }));
  if (!list.length) box.replaceChildren(el('p', scanned < photos.length ? 'Looking for people in your photos…' : `Nobody yet. A face has to be in at least ${PEOPLE_MIN} photos to show up here.`, 'small empty-note'));
}
$('people-on').onclick = () => setFaces(true);
$('people-stop').onclick = () => setFaces(false);

// naming: the same name as someone already named puts the two together
const who = $<HTMLDialogElement>('who');
$('person-name').onclick = () => {
  if (mode.kind !== 'person') return;
  const p = people.find((x) => x.id === (mode as { id: string }).id);
  if (!p) return;
  $<HTMLInputElement>('who-name').value = p.name ?? '';
  $('who-names').replaceChildren(...[...new Set(photos.flatMap(peopleOf))].sort().map((n) => new Option(n)));
  avatar(p.id).then((u) => ($<HTMLImageElement>('who-img').src = u));
  who.showModal();
  $<HTMLInputElement>('who-name').select();
};
$('who-form').addEventListener('submit', async (e) => {
  if (((e as SubmitEvent).submitter as HTMLButtonElement | null)?.value !== 'save' || mode.kind !== 'person') return;
  const id = mode.id, me = people.find((x) => x.id === id), name = $<HTMLInputElement>('who-name').value.trim().replace(/\s+/g, ' ');
  if (!me) return;
  const twin = name ? people.find((x) => x !== me && x.name?.toLowerCase() === name.toLowerCase()) : undefined;
  if (twin) {
    // the same person, found twice: this one's faces join the one already named
    await joinPeople(id, twin.id);
    mode = { kind: 'person', id: twin.id };
  } else if (name) me.name = name; else delete me.name;
  await db.setMeta('people', people);
  indexPeople();
  play('land');
  toast(twin ? `Put together with ${twin.name}.` : name ? `Named ${name}. Search for “${name.split(' ')[0].toLowerCase()}” to find these photos.` : 'Name removed.', 5000);
  runMode(mode);
});
/** "Not them": the selected photos leave this person. Their faces there are marked as nobody's, so they do not come back. */
$('sel-notthem').onclick = async () => {
  if (mode.kind !== 'person') return;
  const id = mode.id, n = picked.size;
  for (const path of picked) {
    const p = byPath.get(path);
    if (!p?.faces) continue;
    for (const f of p.faces) if (f.person === id) f.person = '';
    await db.putPhoto(p);
  }
  indexPeople();
  toast(`Took ${photosN(n)} out.`);
  runMode(mode);
};

/* ---------------- insights ---------------- */
let insightsDirty = true;
let labelEmbs: { name: string; emb: Float32Array }[] | undefined;
// short labels suit SigLIP best (checked on the sample photos and on screenshots)
const LABELS: [string, string][] = [
  ['Beach', 'a beach'], ['Mountains', 'mountains'], ['Food', 'food'], ['Pets', 'a pet dog or cat'], ['Cities', 'a city'],
  ['Documents', 'a document'], ['Screenshots', 'a screenshot'], ['Sunsets', 'a sunset'], ['Snow', 'snow'], ['Flowers', 'flowers'],
  ['Cars', 'a car'], ['Groups', 'a group of people'], ['Forests', 'a forest'], ['Lakes', 'a lake'],
];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const cell = (lv: number, tip: string) => { const c = el('i', null, `l${lv}`); c.dataset.tip = tip; return c; };
const setRun = (title: string, label: string, paths: string[]) => { setView('search'); runMode({ kind: 'set', title, label, paths }); };

/* collections, as the user corrected them: a collection taken off the list, photos taken out of one or put into one */
let collFix: CollFix = { hidden: [], out: {}, in: {} }; // meta 'colls'; ponytail: not in .lumen-index files, so another computer starts uncorrected
/** The collections of these photos (the labels' embeddings must be loaded), with the user's corrections. */
const collsOf = (ps: Photo[]) => { const has = new Set(ps.map((p) => p.path)); return fixCollections(collections(searchable(ps), labelEmbs!), collFix, (p) => has.has(p)); };
const openColl = (c: { name: string; paths: string[] }) => { setView('search'); runMode({ kind: 'set', title: c.name, label: 'Collection · best match first', paths: c.paths, coll: true }); };
async function saveColls() {
  await db.setMeta('colls', collFix);
  thingsFor = -1;
  insightsDirty = true;
}
$('coll-hide').onclick = async () => {
  if (mode.kind !== 'set' || !mode.coll) return;
  collFix.hidden.push(mode.title);
  await saveColls();
  play('pop');
  toast(`Removed the collection “${mode.title}”. Your photos are not touched. Insights can bring it back.`, 6000);
  setView('insights');
};
$('colls-back').onclick = async () => { collFix.hidden = []; await saveColls(); renderInsights(); };
/** "Not in this collection": the selected photos leave it, and stay out. */
$('sel-notcoll').onclick = async () => {
  if (mode.kind !== 'set' || !mode.coll) return;
  const name = mode.title, gone = new Set(picked);
  collFix.out[name] = [...new Set([...(collFix.out[name] ?? []), ...gone])];
  if (collFix.in[name]) collFix.in[name] = collFix.in[name].filter((p) => !gone.has(p));
  await saveColls();
  play('pop');
  toast(`Took ${photosN(gone.size)} out of “${name}”.`);
  runMode({ ...mode, paths: mode.paths.filter((p) => !gone.has(p)) });
};
/** The "Add to album" dialog also puts photos into a collection that missed them. */
$('alb-coll').onchange = async () => {
  const name = $<HTMLSelectElement>('alb-coll').value, paths = albumTarget;
  if (!name) return;
  $<HTMLDialogElement>('albdlg').close();
  collFix.in[name] = [...new Set([...(collFix.in[name] ?? []), ...paths])];
  if (collFix.out[name]) collFix.out[name] = collFix.out[name].filter((p) => !paths.includes(p));
  collFix.hidden = collFix.hidden.filter((n) => n !== name);
  await saveColls();
  play('land');
  toast(`Added ${photosN(paths.length)} to the collection “${name}”.`);
  select(false);
};

/** A trip's name: the town most of its photos were taken in (when location data exists), and its dates. */
const tripName = (t: Trip) => {
  const towns = new Map<string, number>();
  for (const path of t.paths) { const n = placeOf(byPath.get(path)!); if (n) towns.set(n, (towns.get(n) ?? 0) + 1); }
  const town = [...towns].sort((a, b) => b[1] - a[1])[0]?.[0];
  return [town, dateRange(t.start, t.end)].filter(Boolean).join(' · ');
};

/** Places on the 3D globe, or on the flat map when the browser has no WebGL. The 3D code and the Earth imagery load here, on first use. */
async function drawPlaces(points: MapPoint[]) {
  const box = $('map');
  try {
    if (!canWebGL()) throw new Error('no WebGL');
    (await import('./globe')).drawGlobe(box, points);
  } catch { drawMap(box, points); }
}

async function renderInsights() {
  renderFolders();
  if (!insightsDirty) return;
  insightsDirty = false;
  const times = photos.map((p) => p.taken);
  const pl = places(photos), tr = trips(photos, { minN: Math.max(5, Math.min(15, Math.round(photos.length * 0.01))) }); // small libraries still get trips

  const years = times.length ? [new Date(Math.min(...times)).getFullYear(), new Date(Math.max(...times)).getFullYear()] : [0, 0];
  const stat = (big: string, small: string, label: string) =>
    `<div><div class="big">${big}${small ? `<small>${small}</small>` : ''}</div><p class="meta">${label}</p></div>`;
  const vids = photos.filter((p) => p.video).length;
  $('stats').innerHTML =
    stat(fmt(photos.length - vids), '', vids ? `Photos · ${videosN(vids)}` : 'Photos indexed') +
    stat(String(years[1] - years[0] + 1), years[1] > years[0] ? 'years' : 'year', years[0] === years[1] ? String(years[0]) : `${years[0]} to ${years[1]}`) +
    stat(fmt(pl.length), '', 'Places') +
    stat(fmt(tr.length), '', 'Trips');

  // your year in photos: the newest year with enough photos, and the two before it
  const ry = recapYears();
  $('yr-panel').hidden = !ry.length;
  if (ry.length) {
    const y = recapDefault(ry), n = photos.filter((p) => new Date(p.taken).getFullYear() === y);
    $('yr-big').textContent = String(y);
    $('yr-sum').textContent = `${mediaN(n)}, told as a short story: your busiest day, your places and trips, what you photographed most.`;
    const main = el('button', `See your ${y}`, 'btn pri') as HTMLButtonElement;
    main.type = 'button';
    main.onclick = () => openRecap(y);
    $('yr-acts').replaceChildren(main, ...ry.filter((x) => x !== y).slice(0, 3).map((x) => {
      const b = el('button', String(x), 'ghost') as HTMLButtonElement;
      b.type = 'button';
      b.onclick = () => openRecap(x);
      return b;
    }));
  }

  // calendar
  const days = calendar(times), max = Math.max(1, ...days.map((d) => d.n));
  $('cal-range').textContent = `${shortDate(days[0].d)} to ${shortDate(days.at(-1)!.d)}`;
  $('cal').replaceChildren(
    ...['Mon', '', 'Wed', '', 'Fri', '', ''].map((t) => el('span', t)),
    ...days.map(({ d, n }) => cell(level(n, max), `${n ? photosN(n) : 'No photos'} on ${longDate(d)}`)));
  const months = $('months');
  months.replaceChildren(el('span'));
  days.forEach(({ d }, i) => {
    if (d.getDate() !== 1) return;
    const m = el('span', d.toLocaleDateString('en-GB', { month: 'short' }));
    m.style.gridColumn = `${((i / 7) | 0) + 2} / span 3`;
    months.append(m);
  });
  $('cal-total').textContent = fmt(days.reduce((s, x) => s + x.n, 0));
  const busiest = days.reduce((a, b) => (b.n > a.n ? b : a));
  $('f-day').textContent = busiest.n ? photosN(busiest.n) : '—';
  $('f-day-d').textContent = busiest.n ? longDate(busiest.d) : '';
  const byMonth = new Map<string, number>();
  days.forEach(({ d, n }) => { const k = d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }); byMonth.set(k, (byMonth.get(k) ?? 0) + n); });
  const [mName, mCount] = [...byMonth].reduce((a, b) => (b[1] > a[1] ? b : a));
  $('f-month').textContent = mCount ? mName : '—';
  $('f-month-n').textContent = mCount ? photosN(mCount) : '';
  $('f-active').textContent = fmt(days.filter((x) => x.n).length);

  // weekday x hour
  const wh = weekHour(times), whMax = Math.max(1, ...wh.flat()), hh = (h: number) => `${String(h % 24).padStart(2, '0')}:00`;
  $('hours').replaceChildren(el('span'), ...[0, 6, 12, 18].map((h) => { const s = el('span', String(h).padStart(2, '0')); s.style.gridColumn = `${h + 2} / span 2`; return s; }));
  $('wh').replaceChildren(...wh.flatMap((row, d) => [
    el('span', d % 2 || d > 4 ? '' : DAYS[d]),
    ...row.map((c, h) => cell(level(c, whMax), `${c ? photosN(c) : 'No photos'} on ${DAYS[d]}s, ${hh(h)} to ${hh(h + 1)}`)),
  ]));
  const peak = wh.flat().indexOf(Math.max(...wh.flat()));
  $('wh-peak').textContent = photos.length ? `${['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'][(peak / 24) | 0]} around ${hh(peak % 24)}` : '—';

  // places: map and list
  const named = pl.map((c) => ({ ...c, label: placeLabel(c.lat, c.lon) }));
  $('map').hidden = !pl.length;   // no places: no empty globe (and three.js is not loaded for nothing)
  if (pl.length) drawPlaces(named.slice(0, 300).map((c) => ({ lat: c.lat, lon: c.lon, n: c.paths.length, label: c.label, onClick: () => setRun(c.label, 'Place', c.paths) })));
  const top = named.slice(0, 6);
  $('places').replaceChildren(...top.map((c) => {
    const li = el('li'), bar = el('u'), b = el('button', null, 'place-btn') as HTMLButtonElement;
    b.type = 'button';
    b.append(el('span', c.label));
    b.onclick = () => setRun(c.label, 'Place', c.paths);
    bar.style.width = `${(c.paths.length / top[0].paths.length) * 100}%`;
    li.append(b, el('b', fmt(c.paths.length), 'meta'), bar);
    return li;
  }));
  const noLoc = photos.filter((p) => p.lat == null).length;
  $('noloc').textContent = pl.length ? (noLoc ? `${photosN(noLoc)} have no location data: select them and choose Set place to add one.` : '') : 'None of your photos have location data. Phones add it when the camera may use location; screenshots, scans and most downloaded photos have none. To add one, select photos and choose Set place.';

  // trips
  $('trips-panel').hidden = !tr.length;
  $('trips').replaceChildren(...tr.slice(0, 6).map((t) => {
    const name = tripName(t), cover = t.paths[Math.floor(t.paths.length / 2)];
    const a = el('article', null, 'trip');
    a.innerHTML = `<div class="im"><img alt="" src="${thumb(cover)}"></div><div class="row"><div><p></p><span class="meta"></span></div><button class="ghost" type="button">Create trip story</button></div>`;
    a.querySelector('p')!.textContent = name;
    a.querySelector('.meta')!.textContent = mediaN(t.paths.map((x) => byPath.get(x)));
    a.querySelector('.im')!.addEventListener('click', () => setRun(name, 'Trip', t.paths));
    a.querySelector('p')!.addEventListener('click', () => setRun(name, 'Trip', t.paths));
    a.querySelector('button')!.addEventListener('click', () => compose(spread(t.paths.filter((p) => !byPath.get(p)?.video), 6), 'story', name));
    return a;
  }));

  // albums
  const alb = $('albums');
  alb.replaceChildren(...albums.map((a) => {
    const d = el('div', null, 'alb'), live = a.paths.filter((p) => byPath.has(p));
    d.innerHTML = `<div class="im">${live[0] ? `<img alt="" src="${thumb(live[0])}">` : ''}</div><p></p><span class="meta"></span>`;
    d.querySelector('p')!.textContent = a.name;
    d.querySelector('.meta')!.textContent = a.query ? `Smart · “${a.query}”` : mediaN(live.map((x) => byPath.get(x)));
    if (a.query && !live.length) searchItems(a.query).then((r) => {
      const im = d.querySelector('.im')!;
      if (r.items[0]) im.innerHTML = `<img alt="" src="${thumb(r.items[0].path)}">`;
    }).catch(() => {});
    d.onclick = () => { setView('search'); runMode({ kind: 'album', id: a.id }); };
    return d;
  }));
  if (!albums.length) alb.replaceChildren(el('p', 'No albums yet. In Photos, choose Select, pick photos, then Add to album.', 'small empty-note'));

  renderPeople();

  // free up space: duplicates now; screenshots once the search model has had its say (it may need loading)
  const dup = duplicates(searchable(photos));
  const paintFree = (c: ReturnType<typeof freeable>, counting = false) => {
    $('free-gb').textContent = c.bytes ? `Free up ${bytes(c.bytes)}` : counting ? 'Looking…' : 'Nothing to clear';
    const copies = dup.reduce((t, s) => t + s.copies.length, 0), similar = dup.filter((s) => s.paths.length > s.copies.length + 1).length;
    $('dup-n').textContent = [copies && `${fmt(copies)} exact cop${copies === 1 ? 'y' : 'ies'}`, similar && `${fmt(similar)} set${similar === 1 ? '' : 's'} of similar shots`].filter(Boolean).join(' · ') || 'None';
    $('dup-gb').textContent = bytes(c.dupes.bytes);
    $('shot-n').textContent = counting ? 'Looking…' : photosN(c.shots.paths.length);
    $('shot-gb').textContent = bytes(c.shots.bytes);
    $('vid-n').textContent = `${videosN(c.videos.paths.length)} · not counted above`;
    $('vid-gb').textContent = bytes(c.videos.bytes);
    $<HTMLButtonElement>('dup-review').disabled = !dup.length;
    $<HTMLButtonElement>('shot-review').disabled = !c.shots.paths.length;
    $('vid-row').hidden = !c.videos.paths.length;
  };
  paintFree(freeable(photos, dup, new Set(), new Set(albums.flatMap((a) => a.paths))), true);
  cleanable(dup).then((c) => paintFree(c));
  $('dup-review').onclick = () => { setView('search'); runMode({ kind: 'dupes' }); };
  $('shot-review').onclick = () => { setView('search'); runMode({ kind: 'clean', cat: 'shots' }); };
  $('vid-review').onclick = () => { setView('search'); runMode({ kind: 'clean', cat: 'videos' }); };

  // collections: zero-shot labels, embedded once
  $('colls').replaceChildren(el('p', 'Grouping photos by content…', 'small empty-note'));
  try {
    labelEmbs ??= (await embed(LABELS.map(([, q]) => q))).map((emb, i) => ({ name: LABELS[i][0], emb }));
    const cs = collsOf(photos).slice(0, 8);
    $('colls-back').hidden = !collFix.hidden.length;
    $('colls-back').textContent = `Bring back ${collFix.hidden.length === 1 ? `“${collFix.hidden[0]}”` : `the ${collFix.hidden.length} collections you removed`}`;
    $('colls').replaceChildren(...cs.map((c) => {
      const d = el('div', null, 'coll');
      d.innerHTML = `<div class="im"><img alt="" src="${thumb(c.paths[0])}"></div><p></p><span class="meta"></span>`;
      d.querySelector('p')!.textContent = c.name;
      d.querySelector('.meta')!.textContent = mediaN(c.paths.map((x) => byPath.get(x)));
      d.onclick = () => openColl(c);
      return d;
    }));
    if (!cs.length) $('colls').replaceChildren(el('p', 'No collections found yet.', 'small empty-note'));
  } catch {
    $('colls').replaceChildren(el('p', 'Collections are unavailable right now.', 'small empty-note'));
  }
  requestAnimationFrame(() => document.querySelectorAll('.scroll').forEach((s) => (s.scrollLeft = s.scrollWidth)));
}

/* ---------------- your year in photos: a recap told as a story, card by card, to share ---------------- */
const rc = $<HTMLDialogElement>('recap');
const R = {
  year: 0, fmt: 'story' as Format, at: 0, cards: [] as Card[], img: new Map<string, ImageBitmap>(), tok: 0,
  // the player: the moment of the card on show, the card it pushes off (and which way), playing, held still, making a video
  t: 0, from: -1, dir: 1, on: false, held: false, busy: false, dirty: false, raf: 0, last: 0, muted: !soundOn(), mus: undefined as Music | undefined,
};
const RECAP_MIN = 12; // a year with fewer photos has nothing to tell
/** The years that can have a recap, newest first. */
function recapYears() {
  const n = new Map<number, number>();
  for (const p of photos) { const y = new Date(p.taken).getFullYear(); n.set(y, (n.get(y) ?? 0) + 1); }
  return [...n].filter(([, c]) => c >= RECAP_MIN).map(([y]) => y).sort((a, b) => b - a);
}
/** The year to open with: this one, or the one just ended in January and February; else the newest there is. */
function recapDefault(years: number[]) {
  const now = new Date(), want = now.getMonth() < 2 ? now.getFullYear() - 1 : now.getFullYear();
  return years.includes(want) ? want : years[0];
}
/** December and January: a line above the library says the recap is ready. */
function paintRecapBanner() {
  const b = $('yr-banner'), m = new Date().getMonth(), ry = mode.kind === 'library' && (m === 11 || m === 0) ? recapYears() : [];
  const y = ry.length ? recapDefault(ry) : 0;
  b.hidden = !y || y < new Date().getFullYear() - 1;
  if (!b.hidden) { $('yr-banner-t').textContent = `Your ${y} in photos is ready`; b.onclick = () => openRecap(y); }
}
async function openRecap(year?: number) {
  const years = recapYears();
  if (!years.length) return toast(`A recap needs a year with at least ${RECAP_MIN} photos.`);
  R.year = year && years.includes(year) ? year : recapDefault(years);
  $<HTMLSelectElement>('rc-year').replaceChildren(...years.map((y) => new Option(String(y), String(y), false, y === R.year)));
  if (!rc.open) {
    rc.showModal();
    $('rc-mute').setAttribute('aria-pressed', String(!R.muted));
    $('rc-play').focus(); // Space and Enter pause; not the year menu, where the arrow keys would change the year instead of the card
    R.last = performance.now();
    R.raf = requestAnimationFrame(recapTick);
  }
  await buildRecap();
}
async function buildRecap() {
  const my = ++R.tok, say = $('rc-say');
  say.textContent = 'Putting your year together…';
  $('rc-title').textContent = `Your ${R.year} in photos`;
  const ys = photos.filter((p) => new Date(p.taken).getFullYear() === R.year);
  // what the photos show (the Insights collections); screenshots and documents stay off the cards
  const hide = new Set<string>();
  let things: Named[] = [];
  try {
    labelEmbs ??= (await embed(LABELS.map(([, q]) => q))).map((emb, i) => ({ name: LABELS[i][0], emb }));
    const cs = collsOf(ys), dull = (n: string) => n === 'Screenshots' || n === 'Documents';
    for (const c of cs) if (dull(c.name)) c.paths.forEach((p) => hide.add(p));
    things = cs.filter((c) => !dull(c.name)).slice(0, 4).map((c) => ({ name: c.name, n: c.paths.length, path: c.paths[0] }));
  } catch { /* the text model is not at hand (offline, first use): the cards do without */ }
  const fit = (path: string) => !hide.has(path) && !byPath.get(path)?.video;
  const r = recap(photos, R.year, { place: placeOf, people: peopleOf, show: (p) => !hide.has(p.path) });
  // a person's round picture centres on their face, when face grouping knows where it is
  for (const x of r.people) x.box = byPath.get(x.path)?.video ? undefined : byPath.get(x.path)?.faces?.find((f) => people.find((q) => q.id === f.person)?.name === x.name)?.box;
  const tr = trips(ys, { minN: Math.max(5, Math.min(15, Math.round(photos.length * 0.01))) });
  const big = tr.length ? tr.reduce((a, b) => (b.paths.length > a.paths.length ? b : a)) : undefined;
  const all = cards(r, {
    trips: tr.length, things, trip: big && { name: tripName(big), n: big.paths.length, paths: spread(big.paths.filter(fit), 3) },
    before: photos.filter((p) => new Date(p.taken).getFullYear() === R.year - 1).length, // this year against the last: the one comparison a library can make by itself
  });
  // the photos the cards use: the original where its folder is open, else the thumbnail
  // the cards' two faces: Geist, and Archivo at its widest for headlines (fetched when a recap is first opened)
  await import('@fontsource-variable/archivo/wdth.css').then(() => Promise.all([document.fonts.load('700 100px Geist'), document.fonts.load('800 100px "Archivo Variable"')])).catch(() => {});
  await Promise.all([...new Set(all.flatMap((c) => c.paths))].filter((p) => !R.img.has(p)).map(async (p) => {
    const small = byPath.get(p)?.thumb;
    const load = (b: Blob) => createImageBitmap(b, { resizeWidth: 1080, resizeQuality: 'high' });
    try { R.img.set(p, await load((await viewable(p)) ?? small!)); }
    catch { try { R.img.set(p, await load(small!)); } catch { /* the card shows an empty tile */ } }
  }));
  if (my !== R.tok) return;
  R.cards = all;
  say.textContent = '';
  $('rc-dots').replaceChildren(...all.map(() => { const d = el('i'); d.append(el('b')); return d; }));
  R.at = 0;
  // the story plays by itself, with its music, unless the system asks for less motion: then the cards are turned by hand
  recapPlay(!calm.matches);
  recapGo(0);
}

/* The story. A card is drawn for the moment `R.t` (seconds since it came on); while it plays, the clock runs and the
   next card follows when its bars are over. Paused (or with less motion asked for) the cards are pictures, each shown
   at its last moment, and turning one neither pushes nor plays. */
/** Shows card `i`: from its beginning, pushing the one before off, while the story plays; as a picture when it is paused. */
function recapGo(i: number) {
  if (!R.cards.length) return;
  const to = Math.max(0, Math.min(R.cards.length - 1, i));
  R.dir = to < R.at ? -1 : 1;
  R.from = R.on && to !== R.at ? R.at : -1;
  R.at = to;
  R.t = R.on ? 0 : Infinity;
  R.dirty = true;
  const c = R.cards[to], cv = $('rc-cv');
  cv.setAttribute('aria-label', `Card ${to + 1} of ${R.cards.length}. ${c.say}`);
  [...$('rc-dots').children].forEach((d, j) => { d.className = j < to ? 'done' : j === to ? 'on' : ''; (d.firstChild as HTMLElement).style.transform = ''; });
}
/** Plays or pauses the story and its music. Played from a card that is over, it starts that card again (the first, after the last). */
function recapPlay(on: boolean) {
  R.on = on;
  R.dirty = true;
  $('rc-play').setAttribute('aria-label', on ? 'Pause' : 'Play');
  if (!on) return R.mus?.pause();
  if (R.t === Infinity) { if (R.at === R.cards.length - 1 && R.cards.length > 1) R.at = 0; R.from = -1; R.t = 0; recapGo(R.at); }
  if (R.mus) R.mus.play();
  else import('./recapav').then((m) => { if (rc.open && R.on && !R.mus) R.mus = m.music(R.muted); }, () => {}); // without it the story is silent
}
function recapTick(now: number) {
  R.raf = requestAnimationFrame(recapTick);
  const dt = Math.min(0.1, (now - R.last) / 1000), c = R.cards[R.at], run = R.on && !R.held && !R.busy;
  R.last = now;
  if (!c || (!run && !R.dirty)) return; // nothing moves: nothing to draw
  if (run) R.t += dt;
  const dur = c.bars * BAR;
  if (run && R.t >= dur) {
    if (R.at < R.cards.length - 1) recapGo(R.at + 1);
    else { R.t = Infinity; recapPlay(false); } // the last card stays, as the picture to share
  }
  R.dirty = false;
  drawStory($<HTMLCanvasElement>('rc-cv'), R.cards, R.year, R.fmt, R.img, R.at, R.t, R.from, R.dir);
  rc.querySelector<HTMLElement>('#rc-dots .on b')!.style.transform = `scaleX(${Math.min(1, R.t / (R.cards[R.at].bars * BAR))})`;
}
/** Card `i` as a JPEG file, drawn at full size off screen. */
const recapFile = (i: number) => new Promise<File>((done) => {
  const cv = document.createElement('canvas');
  drawStory(cv, R.cards, R.year, R.fmt, R.img, i);
  cv.toBlob((b) => done(new File([b!], `lumen-${R.year}-${i + 1}-${R.cards[i].key}.jpg`, { type: 'image/jpeg' })), 'image/jpeg', 0.92);
});
const recapFiles = () => Promise.all(R.cards.map((_, i) => recapFile(i)));
rc.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('[data-rc],[data-rfmt],#rc-dots i');
  if (!b || !R.cards.length) return;
  if (b.dataset.rfmt) { R.fmt = b.dataset.rfmt as Format; R.dirty = true; rc.querySelectorAll<HTMLElement>('[data-rfmt]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }
  else { recapGo(b.dataset.rc ? R.at + +b.dataset.rc : [...b.parentElement!.children].indexOf(b)); play('tick'); }
});
// on the card itself: a press on its left third goes back, anywhere else goes on; holding it stops the story for as long
let rcHold = 0;
$('rc-cv').addEventListener('pointerdown', () => { rcHold = window.setTimeout(() => { R.held = true; }, 220); });
$('rc-cv').addEventListener('pointerleave', () => { clearTimeout(rcHold); R.held = false; });
$('rc-cv').addEventListener('click', (e) => {
  clearTimeout(rcHold);
  if (R.held) { R.held = false; return; }
  const box = $('rc-cv').getBoundingClientRect();
  recapGo(R.at + (e.clientX - box.left < box.width / 3 ? -1 : 1));
  play('tick');
});
rc.addEventListener('keydown', (e) => {
  const on = (e.target as Element).tagName;
  if (on === 'SELECT') return;
  if (e.key === 'ArrowRight') { recapGo(R.at + 1); play('tick'); }
  else if (e.key === 'ArrowLeft') { recapGo(R.at - 1); play('tick'); }
  else if (e.key === ' ' && on !== 'BUTTON') { e.preventDefault(); recapPlay(!R.on); }
  else if (e.key === 'm' || e.key === 'M') $('rc-mute').click();
});
$('rc-play').onclick = () => recapPlay(!R.on);
$('rc-mute').onclick = () => { R.muted = !R.muted; $('rc-mute').setAttribute('aria-pressed', String(!R.muted)); R.mus?.mute(R.muted); };
document.addEventListener('visibilitychange', () => { if (document.hidden && rc.open && R.on) recapPlay(false); });
rc.addEventListener('close', () => {
  R.tok++;
  cancelAnimationFrame(R.raf);
  R.mus?.stop();
  R.mus = undefined;
  R.on = false;
  for (const b of R.img.values()) b.close();
  R.img.clear();
  R.cards = [];
});
$('rc-close').onclick = () => rc.close();
$<HTMLSelectElement>('rc-year').onchange = (e) => { R.year = +(e.target as HTMLSelectElement).value; buildRecap(); };
$('rc-save').onclick = async () => { if (!R.cards.length) return; const f = await recapFile(R.at); download(f, f.name); $('rc-say').textContent = 'Downloaded.'; };
$('rc-all').onclick = async () => {
  if (!R.cards.length) return;
  $('rc-say').textContent = 'Preparing…';
  try { $('rc-say').textContent = await exportFolder(`Lumen ${R.year} in photos`, await recapFiles()); }
  catch (e) { $('rc-say').textContent = (e as Error).name === 'AbortError' ? '' : `Couldn’t save: ${(e as Error).message}`; }
};
$('rc-share').onclick = async () => {
  if (!R.cards.length) return;
  $('rc-say').textContent = 'Preparing…';
  $('rc-say').textContent = await share(await recapFiles(), `My ${R.year} in photos`);
};
// the whole story as a video with its music, made here frame by frame
$('rc-video').onclick = async () => {
  if (!R.cards.length || R.busy) return;
  const say = $('rc-say'), all = R.cards, year = R.year, cv = document.createElement('canvas');
  recapPlay(false);
  R.busy = true;
  say.textContent = 'Making the video…';
  try {
    const f = await (await import('./recapav')).film(cv, storyLength(all), (T) => { const { i, t } = storyAt(all, T); drawStory(cv, all, year, R.fmt, R.img, i, t, i - 1, 1, true); }, (p) => { say.textContent = `Making the video… ${Math.round(p * 100)}%`; });
    download(f, `lumen-${year}-in-photos${f.name.slice(f.name.lastIndexOf('.'))}`);
    say.textContent = 'Video downloaded.';
  } catch (e) { say.textContent = `Couldn’t make the video: ${(e as Error).message}`; }
  R.busy = false;
};

// one tooltip for every heat cell (places on the globe carry their own name)
const tip = $('tip');
document.addEventListener('pointerover', (e) => {
  const c = (e.target as Element).closest<HTMLElement>('.heat i');
  if (!c) { if (!(e.target as Element).closest('.heat')) tip.hidden = true; return; }
  tip.textContent = c.dataset.tip ?? '';
  tip.hidden = false;
  const r = c.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
  tip.style.top = `${r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8}px`;
});
addEventListener('scroll', () => (tip.hidden = true), true);

/* ---------------- wiring ---------------- */
document.addEventListener('click', (e) => {
  const a = (e.target as Element).closest<HTMLElement>('[data-view],[data-q]');
  if (!a || a === document.body) return; // <body data-view> holds the current view; it is not a link
  e.preventDefault();
  if (a.dataset.q) return search(a.dataset.q);
  if (body.state === 'ready') setView(a.dataset.view as 'search' | 'insights');
});
$('f').onsubmit = (e) => { e.preventDefault(); closeQuery(); if (qPhoto) searchByPhoto(); else search($<HTMLInputElement>('q').value); };
$('f2').onsubmit = (e) => { e.preventDefault(); search($<HTMLInputElement>('q2').value); };
$('pick').onclick = () => addFolder();
$('change').onclick = (e) => { e.preventDefault(); addFolder(); };
$('all').onclick = () => { $<HTMLInputElement>('q').value = ''; runMode({ kind: 'library' }); };
// the logo goes home: the library, at the top of the page (a link, so it still works before the script runs)
document.querySelector<HTMLAnchorElement>('.nav .brand')!.onclick = async (e) => {
  e.preventDefault();
  if (body.state === 'ready') {
    setView('search');
    // the new list's own scroll (to the search box) lands when its view transition swaps it in: go to the top after that
    if (mode.kind !== 'library') { $<HTMLInputElement>('q').value = ''; await runMode({ kind: 'library' }); await transition?.ready.catch(() => {}); }
  }
  scrollTo({ top: 0, behavior: 'smooth' });
};
$('year').onchange = () => runMode(mode);
$('folder').onchange = () => { folderTitle(); runMode(mode); };

/* ---------------- the search box: how the sentence was read, suggestions, settings, search by photo ---------------- */
const qIn = $<HTMLInputElement>('q'), qWrap = $('qwrap'), qPanel = $('q-panel'), qRead = $('q-read'), qMenu = $('q-menu');
const ICON = {
  trash: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5L18 7M9 7V4.5A.5.5 0 0 1 9.5 4h5a.5.5 0 0 1 .5.5V7"/></svg>',
  pin: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.4"/></svg>',
  cal: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>',
  person: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/></svg>',
  clock: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  spark: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/></svg>',
  lens: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>',
  photo: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-9 8"/></svg>',
  x: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};
const TRY = [...document.querySelectorAll<HTMLElement>('.chips [data-q]')].map((b) => b.dataset.q!);

/** The active modes, shown as labelled chips in the box and as switches in the settings menu. */
function paintModes() {
  $('mode-lang').hidden = !anyLang;
  $('mode-sharp').hidden = !sharpOn;
  $('m-lang').setAttribute('aria-checked', String(anyLang));
  $('m-sharp').setAttribute('aria-checked', String(sharpOn));
  $('m-sound').setAttribute('aria-checked', String(soundOn()));
  $('m-sync').setAttribute('aria-checked', String(syncOn));
}
paintModes();

// recent searches, kept in this browser only
let recent: string[] = [];
try { recent = JSON.parse(localStorage.getItem('lumen-recent') ?? '[]'); } catch { /* storage blocked */ }
/** Takes one search out of the recent list, or all of them with no argument. */
function forget(q?: string) {
  recent = q == null ? [] : recent.filter((x) => x !== q);
  try { localStorage.setItem('lumen-recent', JSON.stringify(recent)); } catch { /* storage blocked */ }
  play('pop');
  paintQuery();
}
function remember(q: string) {
  recent = [q, ...recent.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 5);
  try { localStorage.setItem('lumen-recent', JSON.stringify(recent)); } catch { /* storage blocked */ }
}

/** "Searching for sunset · Lisbon × · 2025 ×": the filters read from the sentence, each removable. */
function understood() {
  const pq = readQuery(qIn.value);
  if (!pq.labels.length) return '';
  const what = pq.text ? `<span class="qtok what">${esc(pq.shown)}</span>` : qPhoto ? 'photos like yours' : 'every photo';
  return `Searching for ${what} ${pq.labels.map((l, i) => `<span class="qtok">${l === pq.place ? ICON.pin : pq.people.includes(l) ? ICON.person : ICON.cal}${esc(l)}<button type="button" class="qx" data-raw="${esc(pq.raw[i])}" aria-label="Remove ${esc(l)}">${ICON.x}</button></span>`).join('')}`;
}
const removeWords = (v: string, raw: string) =>
  v.replace(new RegExp(raw.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'i'), ' ').replace(/\s+/g, ' ').trim();

/** The names `of` gives the photos, most photographed first, each with its newest photo. */
function top(of: (p: Photo) => (string | undefined)[] | undefined) {
  const by = new Map<string, Photo[]>();
  for (const p of photos) for (const n of of(p) ?? []) if (n) { const a = by.get(n); if (a) a.push(p); else by.set(n, [p]); }
  return [...by].sort((a, b) => b[1].length - a[1].length).slice(0, 8)
    .map(([name, ps]) => ({ name, n: ps.length, p: ps.reduce((a, b) => (b.taken > a.taken ? b : a)) }));
}
const topPlaces = () => top((p) => [placeOf(p)]);
const topPeople = () => top(peopleOf); // named in a Google Takeout export, or by the user (face grouping)
// what is in the photos: the Insights collections, worked out once the text model is at hand
let things: { name: string; paths: string[] }[] | undefined;
let thingsFor = -1;
async function loadThings() {
  if (thingsFor === photos.length) return;
  thingsFor = photos.length;
  try {
    labelEmbs ??= (await embed(LABELS.map(([, q]) => q))).map((emb, i) => ({ name: LABELS[i][0], emb }));
    things = collsOf(photos).slice(0, 8);
    if (!qPanel.hidden) paintQuery();
  } catch { thingsFor = -1; }
}

let qSel = -1;
const qItem = (icon: string, html: string, v: string, hint: string) =>
  `<button type="button" class="qit" role="option" data-v="${esc(v)}">${icon}<span>${html}</span><span class="hint">${hint}</span></button>`;
/** Repaints what is under the field: the panel when it is open, else just how the sentence was read. */
function paintQuery() {
  const read = understood(), open = !qPanel.hidden;
  qRead.hidden = open || !read;
  qRead.innerHTML = read;
  if (!open) return;
  const t = qIn.value.trim(), low = t.toLowerCase(), last = low.split(/\s+/).pop() ?? '';
  let html = read ? `<div class="qsec qread-in">${read}</div>` : '';
  if (!t && !qPhoto) {
    // each recent search has a bin (grey, red on hover), and the heading one for them all
    if (recent.length) html += `<div class="qsec"><h4>Recent<button type="button" class="qdel all" data-del="" aria-label="Clear recent searches" title="Clear recent searches">${ICON.trash}Clear</button></h4>${recent.map((r) =>
      `<div class="qrow">${qItem(ICON.clock, esc(r), r, '↵')}<button type="button" class="qdel" data-del="${esc(r)}" aria-label="Remove “${esc(r)}” from recent searches" title="Remove from recent searches">${ICON.trash}</button></div>`).join('')}</div>`;
    const places = topPlaces();
    if (places.length) html += `<div class="qsec"><h4>Your places</h4><div class="qchips">${places.map((x) =>
      `<button type="button" class="qch" role="option" data-v="in ${esc(x.name)}"><img alt="" src="${thumb(x.p.path)}">${esc(x.name)} <small>${fmt(x.n)}</small></button>`).join('')}</div></div>`;
    const people = topPeople();
    if (people.length) html += `<div class="qsec"><h4>People</h4><div class="qchips">${people.map((x) =>
      `<button type="button" class="qch" role="option" data-v="${esc(x.name)}"><img alt="" src="${thumb(x.p.path)}">${esc(x.name)} <small>${fmt(x.n)}</small></button>`).join('')}</div></div>`;
    if (things?.length) html += `<div class="qsec"><h4>In your photos</h4><div class="qchips">${things.map((c) =>
      `<button type="button" class="qch" role="option" data-set="${esc(c.name)}"><img alt="" src="${thumb(c.paths[0])}">${esc(c.name)} <small>${fmt(c.paths.length)}</small></button>`).join('')}</div></div>`;
    if (!recent.length) html += `<div class="qsec"><h4>Try</h4>${TRY.map((r) => qItem(ICON.spark, esc(r), r, '↵')).join('')}</div>`;
  } else {
    html += `<div class="qsec">${qPhoto ? qItem(ICON.photo, `Photos like <b>${esc(qPhoto.name)}</b>${t ? ` · ${esc(t)}` : ''}`, t, 'Search') : qItem(ICON.lens, esc(t), t, 'Search')}`;
    if (!qPhoto && last.length > 1) {
      const before = t.replace(/\S+$/, '').replace(/\b(in|at|from|near)\s*$/i, '').trim();
      for (const x of topPlaces().filter((x) => x.name.toLowerCase().startsWith(last) && !low.includes(`in ${x.name.toLowerCase()}`)))
        html += qItem(ICON.pin, `${before ? `${esc(before)} ` : ''}<b>in ${esc(x.name)}</b>`, `${before} in ${x.name}`.trim(), 'Place');
      for (const x of topPeople().filter((x) => x.name.toLowerCase().startsWith(last) && x.name.toLowerCase() !== last))
        html += qItem(ICON.person, `${before ? `${esc(before)} ` : ''}<b>${esc(x.name)}</b>`, `${before} ${x.name}`.trim(), 'Person');
      for (const c of things ?? []) if (c.name.toLowerCase().startsWith(last)) html += qItem(ICON.spark, `<b>${esc(c.name)}</b>`, `set:${c.name}`, 'In your photos');
    }
    html += '</div>';
  }
  html += `<div class="qfoot"><span><kbd>↑</kbd><kbd>↓</kbd> to choose</span><span><kbd>↵</kbd> to search</span><span><kbd>Esc</kbd> to close</span><button type="button" class="drop" data-pick>${ICON.photo}Search by photo: pick, drop or paste one</button></div>`;
  qPanel.innerHTML = html;
  qSel = -1;
}
function openQuery() {
  if (body.state !== 'ready') return;
  qMenu.hidden = true;
  $('q-set').setAttribute('aria-expanded', 'false');
  qPanel.hidden = false;
  qWrap.classList.add('open');
  paintQuery();
  loadThings();
}
function closeQuery() {
  qPanel.hidden = true;
  qWrap.classList.remove('open');
  paintQuery();
}
/** Runs a suggestion: a search, a place, or one of the collections. */
function pickQuery(el: HTMLElement) {
  closeQuery();
  const set = el.dataset.set ?? (el.dataset.v?.startsWith('set:') ? el.dataset.v.slice(4) : undefined);
  if (set) {
    const c = things?.find((x) => x.name === set);
    if (c) { qIn.value = ''; paintQuery(); openColl(c); }
    return;
  }
  qIn.value = el.dataset.v ?? '';
  if (qPhoto) searchByPhoto(); else search(qIn.value);
}
qIn.addEventListener('focus', openQuery);
qIn.addEventListener('click', () => { if (qPanel.hidden) openQuery(); }); // already focused (after a search): no focus event
qIn.addEventListener('input', () => { if (qPanel.hidden) openQuery(); else paintQuery(); });
qIn.addEventListener('blur', () => setTimeout(() => { if (!qWrap.contains(document.activeElement)) closeQuery(); }, 150));
qIn.addEventListener('keydown', (e) => {
  if (qPanel.hidden) return;
  const its = [...qPanel.querySelectorAll<HTMLElement>('[data-v],[data-set]')];
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && its.length) {
    e.preventDefault();
    qSel = (qSel + (e.key === 'ArrowDown' ? 1 : -1) + its.length) % its.length;
    its.forEach((x, i) => x.classList.toggle('sel', i === qSel));
    its[qSel].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && qSel >= 0) { e.preventDefault(); pickQuery(its[qSel]); }
  // Shift+Delete on a recent search, as browsers do in their own suggestions (Delete alone edits the field)
  else if (e.key === 'Delete' && e.shiftKey && qSel >= 0 && its[qSel].nextElementSibling?.matches('[data-del]')) { e.preventDefault(); forget(its[qSel].dataset.v); }
  else if (e.key === 'Escape') closeQuery();
});
// suggestions are chosen on mousedown, so the field keeps focus until the choice is made
qPanel.addEventListener('mousedown', (e) => {
  e.preventDefault();
  const el = (e.target as Element).closest<HTMLElement>('[data-del],[data-v],[data-set],[data-raw]');
  if (el?.dataset.del != null) forget(el.dataset.del || undefined);
  else if (el?.dataset.raw != null) { qIn.value = removeWords(qIn.value, el.dataset.raw); paintQuery(); play('pop'); }
  else if (el) pickQuery(el);
});
qPanel.addEventListener('click', (e) => { if ((e.target as Element).closest('[data-pick]')) openPicker(); });
qRead.addEventListener('click', (e) => {
  const el = (e.target as Element).closest<HTMLElement>('[data-raw]');
  if (!el) return;
  play('pop');
  qIn.value = removeWords(qIn.value, el.dataset.raw!);
  paintQuery();
  if (qPhoto) searchByPhoto(); else search(qIn.value);
});

// settings: the sliders button opens the menu; the chips' × turn a mode off
$('q-set').onclick = () => {
  const open = qMenu.hidden;
  closeQuery();
  qMenu.hidden = !open;
  $('q-set').setAttribute('aria-expanded', String(open));
};
$('m-lang').onclick = () => setLang(!anyLang);
$('m-sharp').onclick = () => setSharp(!sharpOn);
$('m-photo').onclick = () => openPicker();
$('m-sound').onclick = () => { setSound(!soundOn()); paintModes(); desktop?.set({ sync: syncOn, sound: soundOn() }); };
$('m-sync').onclick = () => setSync(!syncOn);
qWrap.querySelectorAll<HTMLElement>('[data-off]').forEach((b) => (b.onclick = () => (b.dataset.off === 'lang' ? setLang(false) : setSharp(false))));
document.addEventListener('click', (e) => {
  if (!qMenu.hidden && !(e.target as Element).closest('#q-menu, #q-set')) { qMenu.hidden = true; $('q-set').setAttribute('aria-expanded', 'false'); }
});
qMenu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { qMenu.hidden = true; $('q-set').setAttribute('aria-expanded', 'false'); $('q-set').focus(); } });

/* search by photo: one of yours, one from this computer or one from the web, picked in the dialog, dropped on the box or
   pasted into it. It is read on this device and never uploaded. */
let qPhoto: { blob: Blob; name: string; url: string; emb?: Float32Array } | undefined;
/** Searches by this photo. `emb`: its embedding, when it is one of the library's (no need to work it out again). */
async function usePhoto(f: File | Blob, name: string, emb?: Float32Array) {
  if (pick.open) pick.close();
  let blob: Blob = f;
  try { if (f instanceof File && needsConvert(name)) blob = await toJpeg(f); } catch { return toast('That photo can’t be read here.'); }
  if (qPhoto) URL.revokeObjectURL(qPhoto.url);
  qPhoto = { blob, name, url: URL.createObjectURL(blob), emb };
  $<HTMLImageElement>('q-img-src').src = qPhoto.url;
  $('q-img-name').textContent = name;
  $('q-img').hidden = false;
  qIn.value = ''; // a new photo starts a new search; a place or date typed after it narrows that
  qIn.placeholder = 'Add a place or date to narrow it';
  searchByPhoto();
}
function clearPhoto() {
  if (!qPhoto) return;
  URL.revokeObjectURL(qPhoto.url);
  qPhoto = undefined;
  $('q-img').hidden = true;
  qIn.placeholder = 'Describe the photo you need';
}
function searchByPhoto() {
  closeQuery();
  setView('search');
  runMode({ kind: 'photo', q: qIn.value.trim() });
  document.querySelector('.melt')?.scrollIntoView({ behavior: 'smooth' });
}
$('q-img-x').onclick = () => { play('pop'); clearPhoto(); if (mode.kind === 'photo') search(qIn.value); qIn.focus(); };
$<HTMLInputElement>('q-file').onchange = (e) => {
  const input = e.target as HTMLInputElement, f = input.files?.[0];
  if (f) usePhoto(f, f.name);
  input.value = '';
};
const imageIn = (d: DataTransfer | null) => [...(d?.files ?? [])].find((f) => f.type.startsWith('image/') || needsConvert(f.name));
let dragDepth = 0;
qWrap.addEventListener('dragenter', (e) => { if (!e.dataTransfer?.types.includes('Files')) return; e.preventDefault(); dragDepth++; $('q-drop').hidden = false; });
qWrap.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
qWrap.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('q-drop').hidden = true; } });
qWrap.addEventListener('drop', (e) => {
  dragDepth = 0;
  $('q-drop').hidden = true;
  const f = imageIn(e.dataTransfer);
  if (!f) return;
  e.preventDefault();
  e.stopPropagation();
  usePhoto(f, f.name);
});
/** An image pasted from the clipboard (a screenshot, or "Copy image" on any web page). */
function pasted(e: ClipboardEvent) {
  const f = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'))?.getAsFile();
  if (!f) { if (pick.open && e.target !== pickQ) pickHint(NOT_COPIED); return; }
  e.preventDefault();
  const name = f.name && f.name !== 'image.png' ? f.name : 'Pasted photo';
  if (pick.open) stage(f, name); else usePhoto(f, name); // in the dialog it is shown first, see stage()
}
qIn.addEventListener('paste', pasted);

// the dialog, on one screen: your photos (newest first, or found by the words in the field), Choose file, Google Images
// with the same words (in a new tab; the image comes back by Paste image), and a photo dropped or pasted anywhere in it
const pick = $<HTMLDialogElement>('photo-pick'), pickQ = $<HTMLInputElement>('pick-q');
const pickBtn = (src: string, label: string, data: string) =>
  `<button type="button" ${data} aria-label="${esc(label)}" title="${esc(label)}"><img alt="" src="${esc(src)}" loading="lazy" draggable="false"></button>`;
const pickHint = (text: string, on = true) => { const h = $('pick-hint'); h.textContent = text; h.classList.toggle('on', on); };
function openPicker() {
  qMenu.hidden = true;
  $('q-set').setAttribute('aria-expanded', 'false');
  closeQuery();
  pickQ.value = '';
  google = opened = false;
  stage();
  pickFilter('');
  pick.showModal();
  pickQ.focus();
}
$('pick-close').onclick = () => pick.close();
pick.addEventListener('close', () => { google = opened = false; stage(); });

// the paste box (#pick-web): where a pasted photo lands and is shown. Nothing is searched until "Find photos like
// this" is pressed (owner, 2026-12-10: a paste that closed the dialog and searched at once showed neither where to
// paste nor what had been pasted: "like a blindfold"). Three looks:
//   a row above your photos ("Paste a photo here"; a click anywhere on it pastes);
//   the Google screen (`google`): the whole dialog, saying in three pictures what to do, before Google is opened;
//   a pasted photo, large, with the one button that searches.
const PASTE_KEY = /Mac/.test(navigator.platform) ? '⌘ V' : 'Ctrl V';
const NOT_COPIED = 'No photo is copied yet. Right-click a photo and choose Copy image.';
let staged: { blob: Blob; name: string; url: string } | undefined;
let google = false, opened = false; // on the Google screen; Google's tab was opened from it
function stage(blob?: Blob, name = 'Pasted photo') {
  if (staged) URL.revokeObjectURL(staged.url);
  staged = blob && { blob, name, url: URL.createObjectURL(blob) };
  const w = $('pick-web'), img = $<HTMLImageElement>('pick-prev'), q = pickQ.value.trim();
  pick.classList.toggle('pasting', google || !!staged);
  w.classList.toggle('has', !!staged);
  w.classList.toggle('on', google && !staged);
  w.classList.remove('nudge');
  $('pick-open').classList.toggle('pri', !opened);
  $('pick-paste').classList.toggle('pri', opened);
  $('pick-open-t').textContent = opened ? 'Open Google again' : q && !LINK.test(q) ? `Search Google for “${q}”` : 'Open Google Images';
  if (staged) img.src = staged.url; else img.removeAttribute('src');
  $('pick-web-t').textContent = staged ? 'Here is your photo' : google ? 'Find a photo on Google' : 'Paste a photo here';
  pickHint(staged ? 'Lumen will find your photos that look like it. It stays on this device.'
    : google ? 'Google opens in a new tab. Lumen waits here.'
    : `Copied one from a web page? Click here, or press ${PASTE_KEY}.`, false);
  if (staged) $('pick-go').focus(); // Enter searches
  else if (google) $(opened ? 'pick-paste' : 'pick-open').focus();
}
$('pick-go').onclick = () => { if (staged) usePhoto(staged.blob, staged.name); };
$('pick-clear').onclick = () => { play('pop'); stage(); };
$('pick-back').onclick = () => { google = opened = false; stage(); pickQ.focus(); };
$('pick-file').onclick = () => $('q-file').click();

// your photos: 120 at a time
let pickList: Photo[] = [], pickShown = 0, pickTok = 0, pickWait = 0;
function paintPickLib(more = false) {
  const from = more ? pickShown : 0;
  pickShown = Math.min(pickList.length, from + 120);
  const html = pickList.slice(from, pickShown).map((p) => pickBtn(thumb(p.path), p.name, `data-path="${esc(p.path)}"`)).join('');
  if (more) $('pick-lib').insertAdjacentHTML('beforeend', html); else $('pick-lib').innerHTML = html;
  $('pick-more').hidden = pickShown >= pickList.length;
}
async function pickFilter(q: string) {
  const my = ++pickTok, n = $('pick-lib-n');
  if (!q.trim()) {
    pickList = [...photos].sort((a, b) => b.taken - a.taken);
    n.textContent = `Your ${photosN(pickList.length)} · newest first`;
  } else {
    n.textContent = 'Searching…';
    const was = lastQ; // the results behind the dialog keep their own search
    try {
      const r = await searchItems(q);
      if (my !== pickTok) return;
      pickList = r.items;
      n.textContent = r.items.length ? `${photosN(r.items.length)} of yours ${r.what}` : 'None of yours match. Try other words, or Google Images.';
    } catch (e) {
      if (my !== pickTok) return;
      pickList = [];
      n.textContent = friendly((e as Error).message);
    } finally { lastQ = was; }
  }
  paintPickLib();
}
pickQ.addEventListener('input', () => {
  clearTimeout(pickWait);
  pickWait = window.setTimeout(() => pickFilter(pickQ.value), 250);
});
$('pick-f').onsubmit = (e) => { e.preventDefault(); clearTimeout(pickWait); pickFilter(pickQ.value); };
$('pick-more').onclick = () => paintPickLib(true);
$('pick-lib').onclick = (e) => {
  const p = byPath.get((e.target as Element).closest<HTMLElement>('[data-path]')?.dataset.path ?? '');
  if (p) usePhoto(p.thumb, p.name, p.emb.length ? p.emb : undefined);
};

// Google Images (or a link that was typed) in a new tab. A page can't show Google inside it, and can't read another
// site's page, so the photo comes back through the clipboard: Copy image there, then Paste photo (or Ctrl V) here.
// Lumen itself contacts no new host: Google sees what is typed, as with any Google search.
const SNIP = /Win/.test(navigator.platform) ? 'Can’t copy it? Press <kbd>Windows</kbd> <kbd>Shift</kbd> <kbd>S</kbd>, drag over the photo, then Paste photo.'
  : /Mac/.test(navigator.platform) ? 'Can’t copy it? Press <kbd>⌘</kbd> <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>4</kbd>, drag over the photo, then Paste photo.' : '';
$('pick-snip').innerHTML = SNIP;
const LINK = /^(https?:\/\/|www\.)/i;
/** The image on the clipboard, if there is one. It throws where the browser refuses to read the clipboard. */
async function copied(): Promise<Blob | undefined> {
  for (const item of await navigator.clipboard.read()) {
    const type = item.types.find((t) => t.startsWith('image/'));
    if (type) return item.getType(type);
  }
}
/** Whether the clipboard may be read without the browser asking (it asks once, on the first Paste photo). */
const mayRead = () => navigator.permissions.query({ name: 'clipboard-read' as PermissionName }).then((p) => p.state === 'granted', () => false);
let before = -1; // the size of the image that was on the clipboard before Google was opened: not what was copied there
// the button among the ways to pick only shows what to do; Google opens from that screen
$('pick-google').onclick = async () => {
  google = true;
  opened = false;
  stage();
  before = (await mayRead()) ? (await copied().catch(() => undefined))?.size ?? -1 : -1;
};
$('pick-open').onclick = () => {
  const q = pickQ.value.trim();
  const url = LINK.test(q) ? q.replace(/^www\./i, 'https://www.')
    : q ? `https://www.google.com/search?${new URLSearchParams({ udm: '2', q })}` : 'https://images.google.com/';
  window.open(url, '_blank', 'noopener,noreferrer');
  opened = true;
  stage();
};
async function paste() {
  try {
    const b = await copied();
    if (b) stage(b); else pickHint(NOT_COPIED);
  } catch { pickHint(`Press ${PASTE_KEY} to paste it.`); } // reading the clipboard refused, or not offered by this browser
}
// a click anywhere on the row pastes; on the Google screen only the button does
$('pick-web').onclick = (e) => { if (!staged && (!google || (e.target as Element).closest('#pick-paste'))) paste(); };
// back from Google: the copied photo shows by itself where the browser lets the page read the clipboard; elsewhere
// the box draws the eye and Paste photo is ready for Enter
let returning = false;
async function cameBack() {
  if (document.hidden || !pick.open || !opened || staged || returning) return;
  returning = true;
  const w = $('pick-web');
  $('pick-paste').focus();
  const b = (await mayRead()) ? await copied().catch(() => undefined) : undefined;
  if (b && b.size !== before && pick.open && !staged) stage(b);
  else { w.classList.remove('nudge'); void w.offsetWidth; w.classList.add('nudge'); }
  returning = false;
}
document.addEventListener('visibilitychange', cameBack);
addEventListener('focus', cameBack);

// anywhere in the dialog: drop a photo (from a folder, or dragged from another tab) or paste one
document.addEventListener('paste', (e) => { if (pick.open) pasted(e); });
const dragged = (e: DragEvent) => !!e.dataTransfer?.types.some((t) => t === 'Files' || t === 'text/uri-list');
pick.addEventListener('dragenter', (e) => { if (dragged(e)) { e.preventDefault(); $('pick-over').hidden = false; } });
pick.addEventListener('dragover', (e) => { if (dragged(e)) e.preventDefault(); });
pick.addEventListener('dragleave', (e) => { if (!pick.contains(e.relatedTarget as Node | null)) $('pick-over').hidden = true; });
pick.addEventListener('drop', (e) => {
  e.preventDefault();
  $('pick-over').hidden = true;
  const f = imageIn(e.dataTransfer);
  if (f) usePhoto(f, f.name);
  else if (dragged(e)) pickHint(`That came as a link. Right-click the image, choose Copy image, then press ${PASTE_KEY} here.`);
});

/* ---------------- AI assistants (desktop app only): a local server they search the library through ---------------- */
// The server is in the desktop app (Lumen Pro: pro/app/mcp.mjs); it hands each tool call to this page, which holds the index and the
// search model. Off until the user switches it on. Lumen still sends nothing anywhere itself, but what an assistant
// reads here goes to that assistant, so the dialog says so, and counts what was handed over.
const mcpSeen = { searches: 0, photos: 0 };
type McpReply = { content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]; isError?: boolean };
const mcpText = (v: unknown): McpReply => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 1) }] });
/** What an assistant is told about a photo. `file` is its place on disk, when the app knows it. */
async function mcpPhoto(p: Photo) {
  const [file] = reachable.has(fid(p.path)) ? await desktop!.locate([{ rel: rel(p.path), size: p.size }]).catch(() => ['']) : [''];
  return {
    id: p.path, name: p.name, kind: p.video ? 'video' : 'photo', taken: new Date(p.taken).toISOString(),
    place: p.lat != null && p.lon != null ? placeLabel(p.lat, p.lon) : undefined,
    people: peopleOf(p).length ? peopleOf(p) : undefined,
    folder: folderOf(p.path)?.name, width: p.w, height: p.h, camera: p.camera,
    text: p.text ? p.text.slice(0, 300) : undefined,
    file: file || undefined,
  };
}
async function mcpCall({ tool, args }: { tool: string; args: Record<string, unknown> }): Promise<McpReply> {
  if (tool === 'library_overview') {
    const t = photos.map((p) => p.taken), n = peopleCounts();
    return mcpText({
      photos: photos.filter((p) => !p.video).length, videos: photos.filter((p) => p.video).length,
      from: t.length ? new Date(Math.min(...t)).toISOString().slice(0, 10) : undefined, to: t.length ? new Date(Math.max(...t)).toISOString().slice(0, 10) : undefined,
      folders: folders.map((f) => f.name),
      places: topPlaces().map((x) => ({ name: x.name, photos: x.n })),
      people: [...new Set(photos.flatMap(peopleOf))].sort(),
      unnamedPeople: people.filter((p) => !p.name && (n.get(p.id) ?? 0) >= PEOPLE_MIN).length || undefined,
      albums: albums.map((a) => (a.query ? { name: a.name, search: a.query } : { name: a.name, photos: a.paths.filter((p) => byPath.has(p)).length })),
    });
  }
  if (tool === 'get_photo') {
    const p = byPath.get(String(args.id ?? ''));
    if (!p) return { ...mcpText('No photo has that id. Use an id from search_photos.'), isError: true };
    const bytes = new Uint8Array(await p.thumb.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    mcpSeen.photos++;
    paintMcp();
    return { content: [{ type: 'image', data: btoa(bin), mimeType: p.thumb.type || 'image/webp' }, { type: 'text', text: JSON.stringify(await mcpPhoto(p), null, 1) }] };
  }
  if (tool === 'search_photos') {
    const q = String(args.query ?? '').trim(), limit = Math.max(1, Math.min(50, Math.round(Number(args.limit) || 12)));
    const was = lastQ; // the search on screen keeps its own state
    try {
      const all = q ? (await searchItems(q)).items : [...photos].sort((a, b) => b.taken - a.taken);
      mcpSeen.searches++;
      paintMcp();
      return mcpText({ query: q, found: all.length, showing: Math.min(limit, all.length), photos: await Promise.all(all.slice(0, limit).map(mcpPhoto)) });
    } finally { lastQ = was; }
  }
  return { ...mcpText(`Unknown tool: ${tool}`), isError: true };
}
const mcpDlg = $<HTMLDialogElement>('mcp');
let mcpState: Awaited<ReturnType<Desktop['mcp']>> | undefined;
function paintMcp() {
  if (!mcpState) return;
  const { on, url, exe, bridge } = mcpState;
  $('m-mcp').setAttribute('aria-checked', String(on));
  $('mcp-sw').setAttribute('aria-checked', String(on));
  $('mcp-how').hidden = !on;
  $('mcp-code').textContent = `claude mcp add --transport http lumen ${url}`;
  $('mcp-json').textContent = JSON.stringify({ mcpServers: { lumen: { command: exe, args: [bridge, url], env: { ELECTRON_RUN_AS_NODE: '1' } } } }, null, 2);
  $('mcp-url').textContent = url;
  $('mcp-seen').textContent = mcpSeen.searches || mcpSeen.photos
    ? `Since Lumen opened: ${fmt(mcpSeen.searches)} search${mcpSeen.searches === 1 ? '' : 'es'} answered, ${photosN(mcpSeen.photos)} shown to an assistant.`
    : 'Nothing has been asked since Lumen opened.';
}
/* ---------------- quick search (desktop app): the search bar it opens over other programs asks this page ---------------- */
const dataUrl = (b: Blob) => new Promise<string>((done) => { const f = new FileReader(); f.onload = () => done(String(f.result)); f.readAsDataURL(b); });
/** The first photos a search finds, for the bar's list. ponytail: each comes with its whole 512 px preview (some 40 KB); make small ones if the list feels slow. */
async function quickSearch(q: string) {
  if (!photos.length) return { found: 0, photos: [], note: 'Open Lumen and add a photo folder first.' };
  const was = lastQ; // the search on screen keeps its own state
  try {
    const only = $<HTMLSelectElement>('folder').value; // the folder chosen here or in quick search: one setting for both
    const items = (await searchItems(q)).items.filter((p) => !only || fid(p.path) === only);
    const some = items.slice(0, 6).map(async (p) => ({ id: p.path, name: p.name, when: shortDate(p.taken), place: placeOf(p) ?? '', video: !!p.video, thumb: await dataUrl(p.thumb) }));
    return { found: items.length, photos: await Promise.all(some) };
  } catch (e) { return { found: 0, photos: [], note: friendly((e as Error).message) }; }
  finally { lastQ = was; }
}
/** Quick search's own folder icon and settings: the same settings as this window's search box, read and changed here. */
function quickBarState() {
  return {
    folders: folders.length > 1 ? folders.map((f) => ({ id: f.id, name: f.name })) : [],
    folder: $<HTMLSelectElement>('folder').value,
    lang: anyLang,
    sharp: $('m-sharp').hidden ? null : sharpOn, // null: this computer's graphics card cannot run it
  };
}
function quickBarSet(s: { folder?: string; lang?: boolean; sharp?: boolean }) {
  const sel = $<HTMLSelectElement>('folder');
  if (typeof s.folder === 'string' && s.folder !== sel.value && (!s.folder || folders.some((f) => f.id === s.folder))) {
    sel.value = s.folder;
    folderTitle();
    if (body.state === 'ready') runMode(mode);
  }
  if (typeof s.lang === 'boolean' && s.lang !== anyLang) setLang(s.lang);
  if (typeof s.sharp === 'boolean' && s.sharp !== sharpOn && !$('m-sharp').hidden) setSharp(s.sharp);
  return quickBarState();
}
/** Enter in the bar: the search in this window, with photo `id` open when one was chosen. */
async function quickOpen([q, id]: [string, string | null]) {
  if (body.state !== 'ready') return;
  document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach((d) => d.close());
  q = q.trim();
  $<HTMLInputElement>('q').value = q;
  if (q) remember(q);
  setView('search');
  await runMode(q ? { kind: 'search', q } : { kind: 'library' });
  const i = id ? list.findIndex((p) => p.path === id) : -1;
  if (i >= 0) openViewer(i);
  else document.querySelector('.melt')?.scrollIntoView({ behavior: 'instant' });
}
if (desktop) {
  // the desktop app wakes this page hidden when photos change while Lumen is closed, and closes it once this says idle
  Object.assign(window, { __lumenWork: () => ({ booted, busy: !booted || scanning || !!job.total || stale.size > 0 }) });
  Object.assign(window, { __lumenMcp: mcpCall, __lumenQuick: quickSearch, __lumenQuickOpen: quickOpen, __lumenQuickState: quickBarState, __lumenQuickSet: quickBarSet });
  // Quick search's dialog: its switch, and the key that opens it, which the user can change (a key that works in
  // every program is the one most likely to be taken already)
  const quickDlg = $<HTMLDialogElement>('quick');
  let quickState: Awaited<ReturnType<Desktop['quick']>> | undefined, recording = false;
  const paintQuick = (s = quickState, note = '') => {
    if (!s) return;
    quickState = s;
    $('m-quick').hidden = false;
    $('m-quick').setAttribute('aria-checked', String(s.on && !s.locked));
    $('quick-sw').setAttribute('aria-checked', String(s.on));
    $('m-quick-t').textContent = s.locked ? 'A key opens a search bar over any program. Part of Lumen Pro.' : s.on && !s.ok ? 'Other programs are using its keys, so it can’t open.' : `${s.key} opens a search bar over any program.`;
    $('quick-key').textContent = recording ? '…' : s.key;
    $('quick-change').textContent = recording ? 'Cancel' : 'Change';
    $('quick-note').textContent = note || (recording ? 'Press the keys you want, with Ctrl, Alt or the Windows key. Esc cancels.'
      : s.on && !s.ok ? 'Other programs are using these keys, so the bar can’t open. Choose another shortcut.' : '');
  };
  desktop.quick().then((s) => paintQuick(s)).catch(() => {});
  $('m-quick').onclick = () => { if (quickState?.locked) return openPro(); qMenu.hidden = true; $('q-set').setAttribute('aria-expanded', 'false'); recording = false; paintQuick(); quickDlg.showModal(); };
  $('quick-sw').onclick = async () => {
    const s = await desktop.quick(!quickState?.on);
    paintQuick(s);
    if (!s.on) play('pop');
    toast(!s.on ? 'Quick search is off.' : s.ok ? `Quick search is on: press ${s.key} in any program.` : 'Other programs are using its keys, so quick search can’t open.', 6000);
  };
  $('quick-change').onclick = () => { recording = !recording; paintQuick(); };
  $('quick-reset').onclick = async () => { recording = false; paintQuick(await desktop.quick(undefined, '')); };
  quickDlg.addEventListener('keydown', async (e) => {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { recording = false; return paintQuick(); }
    // the key by where it is on the keyboard (Alt changes what a key types): a letter, a digit, F1 to F24 or Space
    const key = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : /^F\d{1,2}$/.test(e.code) || e.code === 'Space' ? e.code : '';
    if (!key) return; // Ctrl, Alt or Shift on its own so far
    if (!e.ctrlKey && !e.altKey && !e.metaKey) return paintQuick(undefined, 'Add Ctrl, Alt or the Windows key: a key on its own would be lost to typing.');
    const s = await desktop.quick(undefined, [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', key].filter(Boolean).join('+'));
    recording = false;
    paintQuick(s, s.refused ? 'Another program has that one. Try another.' : '');
  }, true);
  quickDlg.addEventListener('cancel', (e) => { if (recording) { e.preventDefault(); recording = false; paintQuick(); } }); // Esc ends the choosing, not the dialog
  quickDlg.addEventListener('close', () => { recording = false; });
  $('m-mcp').hidden = false;
  desktop.mcp().then((s) => { mcpState = s; paintMcp(); }).catch(() => {});
  $('m-mcp').onclick = () => { if (mcpState?.locked) return openPro(); qMenu.hidden = true; $('q-set').setAttribute('aria-expanded', 'false'); paintMcp(); mcpDlg.showModal(); };
  $('mcp-sw').onclick = async () => {
    mcpState = await desktop.mcp(!mcpState?.on);
    paintMcp();
    if (!mcpState.on) play('pop');
    toast(mcpState.on ? 'AI assistants can now search your photos while Lumen is running.' : 'AI assistants can no longer reach Lumen.');
  };
  mcpDlg.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-copy]');
    if (b) navigator.clipboard.writeText($(b.dataset.copy!).textContent ?? '').then(() => { b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy'), 1500); }, () => {});
  });

  /* ---- Lumen Pro: the free trial, the licence key on this computer, moving it to another one ---- */
  // Pro is three things only the desktop app can do: quick search, AI assistants, and staying on in the background
  // after the window is closed. Whether this computer has Pro is the app's business (its licence code is not part of
  // the open source: without it every answer is "not available" and the three stay off). This is the dialog: what is
  // on and until when, and plain words for everything that can stand in the way.
  const proDlg = $<HTMLDialogElement>('pro');
  const proKey = $<HTMLInputElement>('pro-key'), proEmail = $<HTMLInputElement>('pro-email');
  const day = (t = 0) => shortDate(t * 1000);
  /** Why a licence is not on here, or why what was asked for did not happen. */
  const proWhy = (code: string, p: { free_on?: number; moved?: number } = {}): string => ({
    badkey: 'That is not a Lumen Pro key. Copy the whole key: it starts with LUMEN-.',
    elsewhere: 'This licence is in use on another computer, so Pro is off here.',
    released: 'You moved Pro away from this computer. Enter the key on the other computer to use it there. To use it here again instead, press Activate.',
    email: 'That is not the email this licence was paid with. Use the address your receipt went to.',
    cooling: `This licence was moved on ${day(p.moved)}. A licence can move again after 30 days: on ${day(p.free_on)}.`,
    cap: `This licence has been moved 3 times in the last 12 months. It can move again on ${day(p.free_on)}.`,
    wait: `The other computer may still be using Pro. It is free for this computer on ${day(p.free_on)}: press “Move Pro here” again then.`,
    disputed: 'The bank has disputed the payment for this licence, so Pro is paused until the bank decides. If you did not mean to dispute it, tell your bank; Pro then comes back by itself.',
    reversed: 'The payment for this licence was returned, so the licence no longer works.',
    revoked: 'This licence has been switched off.',
    clock: 'This computer’s clock is set earlier than the last time Lumen ran, so Pro is waiting. Set the date and time, and Pro comes back.',
    offline: 'Lumen could not reach its licence server. Check the internet connection and try again.',
    later: 'The payment service did not answer. Try again in a minute.',
    notyet: 'Lumen Pro is not on sale yet.',
    nohardware: 'Lumen could not read this computer’s ID, which a licence or a trial needs.',
  } as Record<string, string>)[code] ?? 'That did not work. Try again in a minute.';
  let gone = false; // the key is in use on another computer: the dialog offers the way in by email
  function paintPro(s: ProState) {
    proState = s;
    const now = Date.now() / 1000, on = !!s.pro, usable = s.available && !s.unready;
    const left = Math.max(1, Math.ceil(((s.trial ?? 0) - now) / 86400)), days = `${left} day${left === 1 ? '' : 's'}`;
    $('m-pro').hidden = $('m-pro-hr').hidden = false;
    $('m-pro-t').textContent = on && s.kind === 'licence' ? 'On, on this computer.' : on ? `Free trial: ${days} left.`
      : `Quick search, AI assistants and background sync.${usable && !s.trial ? ' Free for 14 days.' : ''}`;
    $('pro-state').textContent =
      !s.available ? 'This copy of Lumen was built from its open source, without Pro. The installers on Lumen’s website include it.'
      : s.unready ? proWhy(s.unready)
      : s.note === 'clock' ? proWhy('clock')
      : s.kind === 'licence' ? `Pro is on. This computer holds your licence. Last checked on ${day(s.checked)}. Pro keeps working without internet until ${day(s.until)}.`
      : s.kind === 'trial' ? `Your free trial is on: ${days} left. It ends on ${day(s.trial)}.`
      : s.note ? proWhy(s.note)
      : s.key && s.until ? 'Lumen Pro needs to go online once to check its licence. Connect to the internet and press Activate. Everything else in Lumen works as usual.'
      : s.trial ? `Your free trial ended on ${day(s.trial)}. A licence key turns Pro back on.`
      : 'Pro is off on this computer. Try it free for 14 days, or enter a licence key.';
    $('pro-try').hidden = !usable || on || !!s.trial;
    $('pro-enter').hidden = !usable || s.kind === 'licence';
    $('pro-have').hidden = s.kind !== 'licence';
    $('pro-sends').hidden = !usable;
    $('pro-mykey').textContent = s.key ?? '';
    if (s.key && !proKey.value) proKey.value = s.key; // moved away or stopped: the key is still here, to use again
    if (s.kind === 'licence') { proKey.value = proEmail.value = ''; gone = false; }
    if (s.problem && ['elsewhere', 'email', 'wait', 'later'].includes(s.problem.code)) gone = true;
    $('pro-gone').hidden = !gone;
    const buy = $<HTMLAnchorElement>('pro-buy');
    buy.hidden = !s.buy;
    if (s.buy) buy.href = s.buy;
    $('pro-note').textContent = !s.problem || (s.problem.code === 'elsewhere' && gone) ? ''
      : `${proWhy(s.problem.code, s.problem)}${s.support ? ` Need help? Write to ${s.support}.` : ''}`;
  }
  /** Asks the app (to start the trial, activate, move, check; or just how things stand) and shows what came of it. */
  async function proDo(what?: 'trial' | 'activate' | 'release' | 'refresh', key?: string, email?: string) {
    const s = await desktop!.pro(what, key, email).catch(() => undefined);
    if (!s) return undefined;
    paintPro(s);
    if (what) { // quick search and AI assistants go on or off with it
      desktop!.quick().then((q) => paintQuick(q)).catch(() => {});
      desktop!.mcp().then((m) => { mcpState = m; paintMcp(); }).catch(() => {});
    }
    return s;
  }
  function openPro() {
    qMenu.hidden = true;
    $('q-set').setAttribute('aria-expanded', 'false');
    gone = false;
    proDo();
    proDlg.showModal();
  }
  $('m-pro').onclick = openPro;
  $('pro-trial').onclick = async () => { if ((await proDo('trial'))?.pro) toast('Your 14-day trial of Lumen Pro has started.', 6000); };
  $('pro-activate').onclick = async () => { if ((await proDo('activate', proKey.value))?.kind === 'licence') toast('Lumen Pro is on, on this computer.', 6000); };
  $('pro-here').onclick = async () => { if ((await proDo('activate', proKey.value, proEmail.value))?.kind === 'licence') toast('Lumen Pro has moved to this computer.', 6000); };
  $('pro-release').onclick = async () => {
    if (!confirm('Move Pro away from this computer?\n\nPro turns off here now. Then enter your licence key on the other computer. A licence can move again after 30 days.')) return;
    const s = await proDo('release');
    if (s && s.kind !== 'licence' && !s.problem) toast('Pro is off here. Enter your key on the other computer.', 8000);
  };
  $('pro-check').onclick = () => proDo('refresh');
  $('pro-copy').onclick = () => navigator.clipboard.writeText($('pro-mykey').textContent ?? '').then(() => { $('pro-copy').textContent = 'Copied'; setTimeout(() => ($('pro-copy').textContent = 'Copy'), 1500); }, () => {});
  proDo().then((s) => {
    // offline for most of a month: say so before Pro stops, not after
    if (s?.kind === 'licence' && (s.until ?? 0) - Date.now() / 1000 < 5 * 86400) toast(`Lumen Pro needs to go online once before ${day(s.until)} to check its licence.`, 9000);
  });
}

/* ---------------- keyboard shortcuts (press ? for the list) ---------------- */
document.addEventListener('keydown', (e) => {
  const typing = (e.target as Element).closest('input:not([type=range]), textarea, select, [contenteditable]');
  const modal = document.querySelector('dialog[open]');
  const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
  if (mod && k === 'k') { e.preventDefault(); return focusSearch(); }
  if (typing || modal || e.altKey) { if (typing && k === 'escape') (typing as HTMLElement).blur(); return; }
  if (mod && k === 'a' && selecting()) { e.preventDefault(); list.forEach((p) => picked.add(p.path)); return paintSel(); }
  // Ctrl with + or − is the photo size too, in Photos (elsewhere, and in a field or a dialog, it stays the browser's own zoom)
  if (mod && body.state === 'ready' && currentView === 'search' && ['+', '=', '-', '_'].includes(k)) { e.preventDefault(); return setZoom(zoom + (k === '-' || k === '_' ? 1 : -1)); }
  if (mod) return;
  if (body.state !== 'ready') return;
  if (k === '/') { e.preventDefault(); focusSearch(); }
  else if (k === 's' && currentView === 'search') select(!selecting());
  else if (k === 'escape' && selecting()) select(false);
  else if (k === '1') setView('search');
  else if (k === '2') setView('insights');
  else if (k === 't') $('theme').click();
  else if ((k === '+' || k === '=') && currentView === 'search') setZoom(zoom - 1);
  else if ((k === '-' || k === '_') && currentView === 'search') setZoom(zoom + 1);
  else if (k === '?') $<HTMLDialogElement>('keys').showModal();
});
function focusSearch() {
  if (body.state !== 'ready') return;
  setView('search');
  scrollTo({ top: 0, behavior: calm.matches ? 'auto' : 'smooth' });
  const q = $<HTMLInputElement>('q');
  q.focus();
  q.select();
}
$('keys-open').onclick = (e) => { e.preventDefault(); $<HTMLDialogElement>('keys').showModal(); };

$('theme').onclick = () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('lumen-theme', root.dataset.theme); } catch { /* storage blocked */ }
};
try { const t = localStorage.getItem('lumen-theme'); if (t) document.documentElement.dataset.theme = t; } catch { /* storage blocked */ }

initComposer({
  thumb,
  original: viewable,
  taken: (p) => byPath.get(p)?.taken ?? Date.now(),
  alt: (p) => byPath.get(p)?.name ?? '',
});

// dev only: lets a test drive indexing with fetched files, since the folder picker is an OS dialog
if (import.meta.env.DEV)
  Object.assign(window, {
    __lumenSharp: () => ({ on: sharpOn, ready: sharpReady(searchable(photos)) }),
    __lumenEmbed: embed, // (texts, model?) → the browser's own text embeddings, to compare with the benchmark's
    __lumenFaces: (images: Blob[]) => ask({ type: 'faces', images }), // the faces the browser finds, to time it and to compare with the benchmark's
    // the open recap stopped and shown as it is at second T of its story, as the video has it (to look at any moment, and to time a frame); returns the story's length
    __lumenRecapAt: (T: number) => { if (R.on) recapPlay(false); const { i, t } = storyAt(R.cards, T); drawStory($<HTMLCanvasElement>('rc-cv'), R.cards, R.year, R.fmt, R.img, i, t, i - 1); return storyLength(R.cards); },
    __lumenAsk: (cos: number) => { askAt = cos; renderPeople(); }, // "Same person?" from another closeness, so a test can be asked about people who are not alike
    // a folder by its handle (a test's folder in the browser's private file system), as "Open a folder" adds one
    __lumenOpen: async (d: FolderHandle) => {
      const f: Folder = { id: newId(), name: d.name, handle: d };
      folders.push(f);
      await saveFolders();
      return sync(f, await walk(d), !photos.length);
    },
    __lumenIndex: async (files: File[]) => {
      let f = folders.find((x) => x.id === 'dev');
      if (!f) { f = { id: 'dev', name: 'Test photos' }; folders.push(f); await saveFolders(); }
      return sync(f, filesMap(files).map, !photos.length); // .json files among them pair up as in a Google Takeout export
    },
  });

/* ---------------- start ---------------- */
(async () => {
  folders = await loadFolders();
  setPhotos(await db.allPhotos());
  albums = await db.allAlbums();
  people = (await db.getMeta<Person[]>('people')) ?? [];
  apart = (await db.getMeta<string[]>('people-apart')) ?? [];
  collFix = { ...collFix, ...(await db.getMeta<CollFix>('colls')) };
  indexPeople();
  if (!photos.length) { booted = true; return setState('empty'); } // nothing to reconnect: start-up is done
  setState('ready');
  fillYears();
  // back where the tab was closed: the same search, album or view; the logo on the other pages (./#home) opens the library
  const home = location.hash === '#home';
  if (home) history.replaceState(null, '', location.pathname + location.search);
  const last = home ? { mode: { kind: 'library' } as Mode } : lastMode();
  if (last.mode.kind === 'search') $<HTMLInputElement>('q').value = last.mode.q;
  runMode(last.mode);
  if (last.view === 'insights') setView('insights');
  upgradeIndex(); // a library indexed by an earlier version
  sharpen().catch(() => {}); // sharper search: photos added since
  keepData();
  unfinished = !!(await db.getMeta<boolean>('unfinished'));
  for (const f of folders) if (f.handle && (await hasAccess(f.handle as FolderHandle).catch(() => false))) await connect(f, syncOn);
  // the desktop app: folders opened before are read again without a click (the app vouches for the request)
  if (desktop && folders.some((f) => f.handle && !reachable.has(f.id)))
    await vouched(async () => {
      for (const f of folders) if (f.handle && !reachable.has(f.id) && (await hasAccess(f.handle as FolderHandle, true).catch(() => false))) await connect(f, syncOn);
    });
  desktop?.set({ sync: syncOn, sound: soundOn() });
  paintReconnect();
  if (unfinished && folders.some((f) => !reachable.has(f.id)))
    toast(`Indexing stopped before it finished. The ${photosN(photos.length)} done so far are kept: press Continue indexing at the top to do the rest.`);
  readTextInPhotos();
  findFaces();
  booted = true;
})();

// installable app: the service worker caches the app for offline use (production builds only)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // On a host that cannot set headers (GitHub Pages) the service worker adds the ones that let the model use every
  // CPU core, and they only reach a page loaded through it. So the very first visit reloads once, as soon as the
  // worker is in charge, unless a folder is already being opened. A page it controls never does this again.
  if (!crossOriginIsolated && !navigator.serviceWorker.controller)
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (body.state === 'empty' && !document.querySelector('dialog[open]')) location.reload();
    }, { once: true });
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// header hides while scrolling down and comes back on scroll up (or near the top)
let lastY = scrollY;
addEventListener('scroll', () => {
  const y = scrollY, nav = document.querySelector('.nav')!;
  if (Math.abs(y - lastY) < 6) return;
  nav.classList.toggle('away', y > lastY && y > 120 && !document.querySelector('dialog[open]'));
  lastY = y;
}, { passive: true });
// first-run hero graphic: its own chunk, so it is not in the first load
const ridge = document.querySelector<HTMLElement>('.ridge');
if (ridge) import('./hero').then((m) => m.hero(ridge));
