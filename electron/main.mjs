// Lumen desktop app: the built site (dist/) in its own window. The page is the same one the website serves; this file
// gives it a window, the headers the website gets from its server, and sends web links to the default browser.
// It also does what a web page cannot (preload.cjs is the page's way to ask): lets the page read the folders the user
// opened before without asking again, moves photos to the Recycle Bin or Trash (Free up space), and hands images from
// the story and post composer to other programs. One instance only (the lock below).
// Lumen Pro (quick search, the server for AI assistants, staying on as a watcher after the window is closed) is not
// part of the open source: it lives in pro/, a private repository checked out beside this one only where the Pro
// installers are built. Without that folder Lumen is the free app and the page shows those features as locked.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, protocol, session, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CSP } from './csp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', 'dist');
const ORIGIN = 'app://lumen';
const mac = process.platform === 'darwin';

// app://lumen/… is a secure, standard origin, so IndexedDB, storage and the folder picker work as on https
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

let win;                 // the one window; with Lumen Pro, while Lumen is closed, none, or one started hidden for work
let quitting = false;
let syncOn = true;       // what the page last said (preload `set`); automatic sync is on unless the user turned it off
let soundOn = true;      // the page's Sounds switch, for quick search's click (kept here: the page may not be running)
function show() {
  if (!win || win.isDestroyed()) return createWindow();
  pro?.shown();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow(visible = true) {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 720, minHeight: 520,
    title: 'Lumen',
    backgroundColor: '#120D0A',
    // a packaged app takes its icon from the program file; `npm run app` runs electron.exe, whose icon is Electron's
    ...(!app.isPackaged && !mac ? { icon: join(root, 'icon-512.png') } : {}),
    show: false,
    // Lumen draws its own title bar: the system keeps only its window buttons
    titleBarStyle: 'hidden',
    ...(mac ? { trafficLightPosition: { x: 18, y: 18 } } : { titleBarOverlay: { color: '#00000000', symbolColor: '#9a8d84', height: 40 } }),
    // backgroundThrottling off: a hidden window must keep indexing at full speed
    webPreferences: { preload: join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, spellcheck: false, backgroundThrottling: false },
  });
  if (visible) win.once('ready-to-show', () => win.show());
  // the taskbar and Alt+Tab say "Lumen", not the website's long page title
  win.on('page-title-updated', (e) => e.preventDefault());
  // a link to another site (Google Images, GitHub, a credit) opens in the default browser, never inside Lumen
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(ORIGIN)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) shell.openExternal(url);
  });
  // Closing the window ends the page (and frees its memory) and quits; with Lumen Pro, Lumen may stay as its watcher
  win.on('close', (e) => { if (!quitting && pro?.close()) e.preventDefault(); });
  win.loadURL(`${ORIGIN}/index.html`);
  return win;
}

/* ---------------- what the page may ask for (preload.cjs) ---------------- */
const fromLumen = (e) => !!e.senderFrame?.url.startsWith(ORIGIN);
// the photo and video types Lumen indexes: nothing else can be sent to the Recycle Bin through it
const MEDIA = /^\.(jpe?g|jpe|jfif|pjpeg|pjp|png|apng|webp|gif|avif|bmp|dib|ico|heic|heif|hif|tiff?|dng|cr2|cr3|crw|nef|nrw|arw|srf|sr2|orf|rw2|raf|pef|srw|x3f|3fr|fff|erf|kdc|dcr|mrw|mos|mef|iiq|rwl|gpr|mp4|m4v|mov|qt|webm|mkv|3gp|3g2|ogv)$/i;
ipcMain.on('lumen:set', (e, s) => { if (fromLumen(e)) { syncOn = !!s?.sync; soundOn = s?.sound !== false; pro?.set(); } });
ipcMain.handle('lumen:gesture', (e) => (fromLumen(e) ? e.sender.executeJavaScript('window.__lumenGesture ? window.__lumenGesture() : undefined', true) : undefined));
// The folders the user opened in Lumen: the app is asked for permission each time the page is handed one (and again,
// behind the scenes, when the page asks to read them after a restart), and that request names the folder.
const opened = new Set();
/** The file `rel` (a path inside one of the opened folders) under `dir`, if it is a photo or video of `size` bytes there. */
function inside(dir, rel, size) {
  const path = normalize(join(dir, rel));
  if (!rel || isAbsolute(rel) || !path.startsWith(dir + sep) || !MEDIA.test(extname(path))) return '';
  try { const s = statSync(path); return s.isFile() && s.size === size ? path : ''; } catch { return ''; }
}
/** Where each of a folder's photos is on disk: the opened folder that holds the first ones is taken as theirs. */
function locate(list) {
  if (!Array.isArray(list) || !list.length) return [];
  const probe = list.slice(0, 3);
  const dir = [...opened].find((d) => probe.every((x) => inside(d, x.rel, x.size)));
  return list.map((x) => (dir ? inside(dir, x.rel, x.size) : ''));
}
ipcMain.handle('lumen:locate', (e, list) => (fromLumen(e) ? locate(list) : []));
ipcMain.handle('lumen:trash', async (e, list) => {
  if (!fromLumen(e)) return [];
  const done = [];
  for (const path of locate(list)) {
    try { if (path) await shell.trashItem(path); done.push(!!path && !existsSync(path)); } catch { done.push(false); }
  }
  return done;
});
// Images made in the story and post composer, written to a folder of Lumen's own for a drag out of the window (the
// page cannot hand a file to another program by itself). Only the latest set is kept; the folder goes when Lumen quits.
const shareDir = () => join(app.getPath('temp'), 'lumen-share');
let shared = { id: '', files: [] };
ipcMain.handle('lumen:share', (e, list) => {
  if (!fromLumen(e) || !Array.isArray(list) || !list.length) return '';
  rmSync(shareDir(), { recursive: true, force: true });
  mkdirSync(shareDir(), { recursive: true });
  const files = [];
  for (const f of list.slice(0, 20)) {
    const name = String(f?.name ?? '').replace(/[^\w.-]/g, '_');
    if (!/^lumen-[\w-]+\.jpg$/.test(name) || !(f.bytes instanceof ArrayBuffer || ArrayBuffer.isView(f.bytes)) || f.bytes.byteLength > 50e6) continue;
    const path = join(shareDir(), name);
    writeFileSync(path, Buffer.from(f.bytes));
    files.push(path);
  }
  shared = { id: randomBytes(8).toString('hex'), files };
  return files.length ? shared.id : '';
});
ipcMain.on('lumen:drag', (e, id) => {
  if (!fromLumen(e) || id !== shared.id || !shared.files.length) return;
  const icon = nativeImage.createFromPath(shared.files[0]).resize({ width: 96 });
  e.sender.startDrag(shared.files.length > 1 ? { files: shared.files, icon } : { file: shared.files[0], icon });
});
app.on('will-quit', () => { try { rmSync(shareDir(), { recursive: true, force: true }); } catch { /* in use: the system clears its temp folder */ } });

/* ---------------- Lumen Pro, when pro/ is here ---------------- */
// Without it, the page's questions about Pro get the free app's answers: not available, locked.
const started = app.whenReady();
const pro = await import('../pro/app/desktop.mjs').then((m) => m.desktop({
  root, mac, MEDIA, ready: started, fromLumen,
  window: () => win, createWindow, show,
  quit: () => { quitting = true; app.quit(); }, quitting: () => quitting,
  sync: () => syncOn, sound: () => soundOn,
})).catch((e) => { if (e?.code !== 'ERR_MODULE_NOT_FOUND') console.error('Lumen Pro could not start:', e); });
if (!pro) {
  const answer = (value) => (e) => (fromLumen(e) ? value : undefined);
  ipcMain.handle('lumen:pro', answer({ available: false }));
  ipcMain.handle('lumen:mcp', answer({ locked: true, on: false, url: '', exe: '', bridge: '' }));
  ipcMain.handle('lumen:quick', answer({ on: false, ok: false, key: '', refused: false, locked: true }));
}

app.on('second-instance', show);
app.on('before-quit', () => { quitting = true; });

started.then(async () => {
  // the files of dist/, with the security policy and the isolation headers that let the model use every CPU core (the website's server sends them too)
  protocol.handle('app', async (req) => {
    const path = normalize(join(root, decodeURIComponent(new URL(req.url).pathname)));
    if (path !== root && !path.startsWith(root + sep)) return new Response('Not found', { status: 404 });
    const res = await net.fetch(pathToFileURL(path).href).catch(() => new Response('Not found', { status: 404 }));
    const headers = new Headers(res.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
    headers.set('Content-Security-Policy', CSP); // a worker obeys only a header: this is what covers the indexing worker
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(res.body, { status: res.status, headers });
  });
  // a Mac app needs its menu for Copy, Paste and Quit; elsewhere Lumen has no menu bar
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]) : null);
  // A folder the browser engine will not hand to a page as a whole (the user's home folder, AppData, Windows' own):
  // without an answer here the page would wait for ever. Say why, and let them choose another.
  session.defaultSession.on('file-system-access-restricted', async (_e, details, callback) => {
    await dialog.showMessageBox(win, {
      type: 'info', buttons: ['OK'], message: 'Lumen can’t open that folder',
      detail: `“${details.path}” holds system files, so it can’t be opened as a whole. Choose a folder inside it, or another folder.`,
    }).catch(() => {});
    callback('deny');
  });
  // Lumen's own page may have what it asks for (the default); a folder it is given is noted for `locate` above
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const ours = wc.getURL().startsWith(ORIGIN);
    if (ours && permission === 'fileSystem' && details.isDirectory && typeof details.filePath === 'string') {
      const dir = normalize(details.filePath).replace(/[\\/]+$/, '');
      opened.add(dir);
      pro?.folder(dir);
    }
    callback(ours);
  });
  createWindow();
  await pro?.start(); // the licence is read while the window loads
  app.on('activate', show); // a Mac: the Dock icon brings the window back
});

// the window is gone: Lumen quits, unless Lumen Pro keeps it as the watcher
app.on('window-all-closed', () => { if (!mac && !pro?.stays()) app.quit(); });
