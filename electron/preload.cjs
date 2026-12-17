// The desktop app's bridge: the few things the page (dist/, the same one the website serves) can ask the app for.
// It runs before the page, apart from it; the page sees only `window.lumenDesktop` and these functions.
const { contextBridge, ipcRenderer } = require('electron');

// A page never learns where a file is on disk, and Lumen's does not either. The app knows which folders the user opened
// (it is asked each time the page is given one), so the page names a photo by its place inside its folder and its size,
// and the app finds it among those folders: nothing outside them can be reached this way.
const items = (list) => (Array.isArray(list) ? list.map((x) => ({ rel: String(x?.rel ?? ''), size: Number(x?.size) || 0 })) : []);

contextBridge.exposeInMainWorld('lumenDesktop', {
  /** What the app should keep running in the background for (automatic sync), and whether quick search may click. */
  set: (s) => ipcRenderer.send('lumen:set', { sync: !!s?.sync, sound: s?.sound !== false }),
  /** Runs the page's `__lumenGesture` as a click would, so folders the user opened before can be read again without asking. */
  gesture: () => ipcRenderer.invoke('lumen:gesture'),
  /** Where photos of one folder are on disk: a path for each ('' when not found), for [{ rel, size }]. */
  locate: (list) => ipcRenderer.invoke('lumen:locate', items(list)),
  /** Moves photos of one folder to the Recycle Bin or Trash. Resolves true or false for each of [{ rel, size }]. */
  trash: (list) => ipcRenderer.invoke('lumen:trash', items(list)),
  /** The local server for AI assistants: its state, and (given true or false) turning it on or off. */
  mcp: (on) => ipcRenderer.invoke('lumen:mcp', typeof on === 'boolean' ? on : undefined),
  /** Quick search (the search bar on a key from any program): its state, and (given true or false) turning it on or off. */
  // `key`: a shortcut of the user's choosing, such as 'Control+Alt+F'; '' for Lumen's own. `refused` in the answer: the system would not give it.
  quick: (on, key) => ipcRenderer.invoke('lumen:quick', typeof on === 'boolean' ? on : undefined, typeof key === 'string' ? key.slice(0, 40) : undefined),
  /** Finished images from the story and post composer, kept by the app as files for a drag out of the window: an id. */
  share: (files) => ipcRenderer.invoke('lumen:share', Array.isArray(files) ? files.slice(0, 20).map((f) => ({ name: String(f?.name ?? ''), bytes: f?.bytes })) : []),
  /**
   * Lumen Pro: its state on this computer. Given 'trial' (start the 14 days), 'activate' (a licence key, and the email
   * it was paid with when the old computer is gone), 'release' (move Pro away from this computer) or 'refresh', it
   * does that first. { available: false } in a build without Pro.
   */
  pro: (what, key, email) => ipcRenderer.invoke('lumen:pro', ['trial', 'activate', 'release', 'refresh'].includes(what) ? what : undefined, typeof key === 'string' ? key.slice(0, 600) : undefined, typeof email === 'string' ? email.slice(0, 200) : undefined),
  /** Starts dragging those files out of the window (into Instagram's upload box, a folder, another program). */
  drag: (id) => ipcRenderer.send('lumen:drag', String(id)),
});
