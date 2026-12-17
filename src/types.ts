/** One indexed photo or video. Stored in IndexedDB; the original file stays where it is on disk. */
export interface Photo {
  path: string;          // "<folder id>/<path inside that folder>", e.g. "f1a2b3/2024/Brighton/IMG_0412.jpg"
  name: string;
  size: number;
  mtime: number;         // file lastModified, used to spot changed files
  w: number;
  h: number;
  taken: number;         // ms since epoch: EXIF date, else file date
  lat?: number;
  lon?: number;
  camera?: string;
  thumb: Blob;           // ~512px WebP for the grid
  emb: Float32Array;     // SigLIP image embedding, unit length (for a video: the average of its frames)
  clip?: Float32Array;   // CLIP ViT-B/32 image embedding, made on first use of search in other languages
  sharp?: Float32Array;  // SigLIP2-Large image embedding for sharper search, made from the thumbnail while that is on
  text?: string;         // words read from the photo (screenshots, receipts, documents)
  ocr?: number | boolean; // OCR_VERSION (ocr.ts) once text reading has been tried for this photo; true: an earlier version
  video?: Video;         // set for video files
  people?: string[];     // who is in it, by the names in its Google Takeout file; set (even if empty) once that file is read
  faces?: Face[];        // the faces found in it, once it has been scanned for them (face grouping, when it is on)
  fv?: number;           // FACE_V (faces.ts) of the scan that found them
}

/** A face in a photo. `box` is x, y, width and height as fractions of the photo; `emb` is what SFace says about it (128 numbers, unit length). */
export interface Face {
  box: [number, number, number, number];
  score: number;         // how sure the detector was
  emb: Float32Array;
  person?: string;       // the id of the person it was grouped with; '' when the user said it is not who it was grouped with
  t?: number;            // in a video: the second of the still it was found in (`box` is then a fraction of that still)
}

/** What a Google Takeout .json file knows about its photo (takeout.ts). */
export interface Sidecar {
  taken?: number;
  lat?: number;
  lon?: number;
  people: string[];
}

/** A video is searched by a few frames sampled through it, so a match can jump to the right moment. */
export interface Video {
  duration: number;      // seconds
  times: number[];       // seconds, one per frame
  frames: Float32Array[]; // SigLIP embedding per frame, unit length
  texts?: string[];      // words read from each frame ('' where none were, or the frame was not read), once text reading ran
}

/** A folder in the library. The handle is missing in browsers without folder access (then it lasts one visit). */
export interface Folder {
  id: string;
  name: string;
  handle?: FileSystemDirectoryHandle;
  saved?: number;        // when the portable index was last written into this folder
}

export interface Album {
  id: string;
  name: string;
  paths: string[];       // ignored for smart albums
  created: number;
  query?: string;        // smart album: contents are the results of this search, recomputed when opened
}

/** Work sent to the indexing worker. `decoded` is a browser-readable copy (iPhone HEIC photos), `frames` are video stills. */
export interface IndexItem {
  path: string;
  file: File;
  side?: Sidecar;        // from the photo's Google Takeout file, when the folder has one
  decoded?: Blob;
  frames?: { blobs: Blob[]; times: number[]; duration: number; w: number; h: number };
}

/** Messages from the indexing worker to the page. */
export type WorkerOut =
  | { type: 'model'; loaded: number; total: number; which: 'vision' | 'text' | 'multi' | 'clip' | 'sharp' | 'faces' }
  | { type: 'device'; gpu: boolean }
  | { type: 'photo'; photo: Photo }
  | { type: 'skip'; path: string; reason?: string }
  | { type: 'done' }
  | { type: 'embs'; id: number; embs: Float32Array[] }
  | { type: 'faces'; id: number; faces: Face[][] }           // the faces found in each image sent
  | { type: 'net'; entries: { url: string; size: number }[] }
  | { type: 'error'; message: string; id?: number };

export type WorkerIn =
  | { type: 'index'; items: IndexItem[] }
  | { type: 'text'; id: number; texts: string[]; model?: 'multi' | 'sharp' }  // the search model unless named
  | { type: 'images'; id: number; images: Blob[]; model?: 'clip' | 'sharp' }  // thumbnails to embed, likewise
  | { type: 'faces'; id: number; images: Blob[] }                               // photos (or thumbnails) to find faces in
  | { type: 'pause'; on: boolean };
