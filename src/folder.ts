// Reading the photo folder and exporting albums. Chrome and Edge use the File System Access API;
// other browsers fall back to a folder <input> (originals then stay reachable only for this visit).
import { zipSync } from 'fflate';
import { sidecarFor } from './takeout';
import type { OS } from './util';

// Every photo and video format a browser can show, plus the ones Lumen converts first (HEIC, TIFF, camera RAW).
const NATIVE = /\.(jpe?g|jpe|jfif|pjpeg|pjp|png|apng|webp|gif|avif|bmp|dib|ico)$/i;
const HEIC = /\.(heic|heif|hif)$/i;
const TIFF = /\.tiff?$/i;
const RAW = /\.(dng|cr2|cr3|crw|nef|nrw|arw|srf|sr2|orf|rw2|raf|pef|srw|x3f|3fr|fff|erf|kdc|dcr|mrw|mos|mef|iiq|rwl|gpr)$/i;
const VIDEO = /\.(mp4|m4v|mov|qt|webm|mkv|3gp|3g2|ogv)$/i;   // ponytail: AVI, WMV and FLV are left out because browsers can't play them
const MEDIA = (name: string) => NATIVE.test(name) || HEIC.test(name) || TIFF.test(name) || RAW.test(name) || VIDEO.test(name);
export const isVideo = (name: string) => VIDEO.test(name);
export const isHeic = (name: string) => HEIC.test(name);
export const isTiff = (name: string) => TIFF.test(name);
export const isRaw = (name: string) => RAW.test(name);
/** Photos the browser can't show as they are: Lumen converts these to JPEG first. */
export const needsConvert = (name: string) => HEIC.test(name) || TIFF.test(name) || RAW.test(name);

type Dir = FileSystemDirectoryHandle & {
  entries(): AsyncIterable<[string, FileSystemHandle]>;
  queryPermission(o: { mode: string }): Promise<PermissionState>;
  requestPermission(o: { mode: string }): Promise<PermissionState>;
};
type Picker = (o: { id?: string; mode?: string }) => Promise<Dir>;
const picker = (globalThis as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker?.bind(globalThis);

/** Opens a photo. `side` opens its Google Takeout file, when the folder has one. */
export type Opener = (() => Promise<File>) & { side?: () => Promise<File> };
export type FolderHandle = Dir;

const JSON_FILE = /\.json$/i;
/** An opener for the photo `name` that knows its Takeout file among the .json files of the same folder. */
const opener = <T>(open: () => Promise<File>, name: string, jsons: Map<string, T> | undefined, get: (j: T) => Promise<File>): Opener => {
  const s = jsons?.size ? sidecarFor(name, jsons) : undefined;
  return s ? Object.assign(open, { side: () => get(jsons!.get(s)!) }) : open;
};

/** Every image under `dir`, keyed by path relative to it. Hidden files and folders are skipped. */
export async function walk(dir: Dir, prefix = '', out = new Map<string, Opener>()) {
  const media: [string, FileSystemFileHandle][] = [], jsons = new Map<string, FileSystemFileHandle>();
  for await (const [name, h] of dir.entries()) {
    if (name.startsWith('.')) continue;
    if (h.kind === 'directory') await walk(h as Dir, `${prefix}${name}/`, out);
    else if (MEDIA(name)) media.push([name, h as FileSystemFileHandle]);
    else if (JSON_FILE.test(name)) jsons.set(name, h as FileSystemFileHandle);
  }
  for (const [name, h] of media) out.set(prefix + name, opener(() => h.getFile(), name, jsons, (j) => j.getFile()));
  return out;
}

export const canPickFolder = !!picker;

/**
 * What to say as the system's folder window opens. Windows lists folders only, so a folder of photos looks empty
 * ("No items match your search"); a Mac greys the photos out; Linux does either. Chrome and Edge name the button
 * "Select Folder" on Windows and "Select" elsewhere; other browsers' labels vary, so they get no name.
 */
export function folderTip(os: OS, api = canPickFolder) {
  const seen = os === 'windows' ? 'hides your photos' : os === 'mac' ? 'greys your photos out' : 'may hide your photos';
  const click = os === 'windows' ? 'click Select Folder' : api ? 'click Select' : 'confirm at the bottom';
  return `The folder window ${seen}: that’s normal. Open your photo folder, then ${click}.`;
}
export const pickFolder = () => picker!({ id: 'lumen', mode: 'read' });
export const hasAccess = async (d: Dir, ask = false) =>
  (await d.queryPermission({ mode: 'read' })) === 'granted' ||
  (ask && (await d.requestPermission({ mode: 'read' })) === 'granted');

/** The photos among a folder's files (as a folder `<input>` lists them), keyed by path inside the folder, and the folder's name. */
export function filesMap(files: File[]) {
  const map = new Map<string, Opener>();
  const dirOf = (f: File) => f.webkitRelativePath.slice(0, f.webkitRelativePath.lastIndexOf('/') + 1);
  const jsons = new Map<string, Map<string, File>>(); // the .json files of each folder
  for (const f of files) if (JSON_FILE.test(f.name)) jsons.set(dirOf(f), (jsons.get(dirOf(f)) ?? new Map<string, File>()).set(f.name, f));
  let name = 'Folder';
  for (const f of files) {
    const parts = f.webkitRelativePath.split('/');
    if (parts.length > 1) name = parts[0];
    if (!MEDIA(f.name)) continue;
    map.set(parts.slice(1).join('/') || f.name, opener(async () => f, f.name, jsons.get(dirOf(f)), async (j) => j));
  }
  return { name, map };
}

/** Fallback for browsers without folder handles. Resolves with an empty map if the user cancels. */
export const pickFiles = () =>
  new Promise<{ name: string; map: Map<string, Opener> }>((res) => {
    const i = Object.assign(document.createElement('input'), { type: 'file', multiple: true });
    i.setAttribute('webkitdirectory', '');
    i.onchange = () => res(filesMap([...(i.files ?? [])]));
    i.addEventListener('cancel', () => res({ name: '', map: new Map() }));
    i.click();
  });

/** File names made unique within one export: "IMG_1.jpg", "IMG_1 (2).jpg". */
export const uniqueNames = (names: string[]) => {
  const seen = new Map<string, number>();
  return names.map((n) => {
    const k = n.toLowerCase(), c = (seen.get(k) ?? 0) + 1;
    seen.set(k, c);
    if (c === 1) return n;
    const dot = n.lastIndexOf('.');
    return dot > 0 ? `${n.slice(0, dot)} (${c})${n.slice(dot)}` : `${n} (${c})`;
  });
};

const safe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Lumen album';

/**
 * Export photos as a real folder: the user picks where, and a subfolder named after the album is created
 * with the original files. Browsers without folder access get a .zip download of the same folder instead.
 */
export async function exportFolder(name: string, files: File[]): Promise<string> {
  const folder = safe(name), names = uniqueNames(files.map((f) => f.name));
  if (picker) {
    const parent = await (picker as (o: object) => Promise<FileSystemDirectoryHandle>)({ id: 'lumen-export', mode: 'readwrite' });
    const dir = await parent.getDirectoryHandle(folder, { create: true });
    for (const [i, f] of files.entries()) {
      const w = await (await dir.getFileHandle(names[i], { create: true })).createWritable();
      await w.write(f);
      await w.close();
    }
    return `Saved ${files.length} photo${files.length === 1 ? '' : 's'} to “${folder}”.`;
  }
  const entries: Record<string, [Uint8Array, { level: 0 }]> = {};
  for (const [i, f] of files.entries()) entries[`${folder}/${names[i]}`] = [new Uint8Array(await f.arrayBuffer()), { level: 0 }];
  download(new Blob([zipSync(entries) as Uint8Array<ArrayBuffer>], { type: 'application/zip' }), `${folder}.zip`);
  return `Downloaded “${folder}.zip”.`;
}

/* ---------- writing into folders (Chrome and Edge only) ---------- */
export const canWrite = async (d: Dir, ask = false) =>
  (await d.queryPermission({ mode: 'readwrite' })) === 'granted' ||
  (ask && (await d.requestPermission({ mode: 'readwrite' })) === 'granted');

/** The folder holding `path` (relative to `dir`) and the file's own name. */
async function locate(dir: FileSystemDirectoryHandle, path: string) {
  const parts = path.split('/');
  let d = dir;
  for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p);
  return { parent: d, name: parts.at(-1)! };
}

const exists = async (d: FileSystemDirectoryHandle, name: string) => {
  try { await d.getFileHandle(name); return true; } catch { return false; }
};

export const pickDestination = () => (picker as (o: object) => Promise<FileSystemDirectoryHandle>)({ id: 'lumen-move', mode: 'readwrite' });

/**
 * Moves files out of the photo folder into `dest`: copy, check the copy's size, then remove the original.
 * Returns the paths that were moved. A file is only removed once its copy is confirmed.
 */
export async function moveFiles(src: Dir, dest: FileSystemDirectoryHandle, paths: string[]) {
  const moved: string[] = [];
  for (const path of paths) {
    try {
      const { parent, name } = await locate(src, path);
      const file = await (await parent.getFileHandle(name)).getFile();
      let out = name;
      for (let n = 2; await exists(dest, out); n++) { const dot = name.lastIndexOf('.'); out = dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`; }
      const w = await (await dest.getFileHandle(out, { create: true })).createWritable();
      await w.write(file);
      await w.close();
      if ((await (await dest.getFileHandle(out)).getFile()).size !== file.size) continue;
      await parent.removeEntry(name);
      moved.push(path);
    } catch { /* leave this file where it is */ }
  }
  return moved;
}

/** Deletes files from the photo folder, for good (a browser has no Recycle Bin). Returns the paths that were deleted. */
export async function removeFiles(src: Dir, paths: string[]) {
  const removed: string[] = [];
  for (const path of paths) {
    try { const { parent, name } = await locate(src, path); await parent.removeEntry(name); removed.push(path); }
    catch { /* leave this file where it is */ }
  }
  return removed;
}

export async function readFileAt(dir: Dir, name: string) {
  try { return await (await dir.getFileHandle(name)).getFile(); } catch { return undefined; }
}
export async function writeFileAt(dir: Dir, name: string, data: Blob) {
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(data);
  await w.close();
}

export const download = (b: Blob, name: string) => {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(b), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1e4);
};
