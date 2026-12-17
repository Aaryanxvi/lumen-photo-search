import type { Album, Photo } from './types';

// Plain IndexedDB: photos (keyed by path), albums (keyed by id) and a small key/value meta store.
let dbp: Promise<IDBDatabase> | undefined;
const db = () =>
  (dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('lumen', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('photos', { keyPath: 'path' });
      r.result.createObjectStore('albums', { keyPath: 'id' });
      r.result.createObjectStore('meta');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));

const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });

const store = async (name: string, mode: IDBTransactionMode = 'readonly') =>
  (await db()).transaction(name, mode).objectStore(name);

export const allPhotos = async () => req<Photo[]>((await store('photos')).getAll());
export const putPhoto = async (p: Photo) => req((await store('photos', 'readwrite')).put(p));
export const deletePhotos = async (paths: string[]) => {
  const s = await store('photos', 'readwrite');
  await Promise.all(paths.map((p) => req(s.delete(p))));
};
export const clearPhotos = async () => req((await store('photos', 'readwrite')).clear());

export const allAlbums = async () => req<Album[]>((await store('albums')).getAll());
export const putAlbum = async (a: Album) => req((await store('albums', 'readwrite')).put(a));
export const deleteAlbum = async (id: string) => req((await store('albums', 'readwrite')).delete(id));

export const getMeta = async <T>(k: string) => req<T | undefined>((await store('meta')).get(k));
export const setMeta = async (k: string, v: unknown) => req((await store('meta', 'readwrite')).put(v, k));

/** Closes the connection (before deleting the database). */
export const close = async () => { if (dbp) (await dbp).close(); dbp = undefined; };
