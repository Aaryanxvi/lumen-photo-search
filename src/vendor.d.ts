// piexifjs ships no types; only the parts Lumen uses are declared.
declare module 'piexifjs' {
  type Ifd = Record<number, unknown>;
  interface Exif { '0th'?: Ifd; Exif?: Ifd; GPS?: Ifd; Interop?: Ifd; '1st'?: Ifd; thumbnail?: string | null }
  const piexif: {
    load(binary: string): Exif;
    dump(exif: Exif): string;
    insert(exifBinary: string, jpegBinary: string): string;
  };
  export default piexif;
}

// utif ships no types; only the parts Lumen uses are declared.
declare module 'utif' {
  interface Page { width: number; height: number; t256?: number[]; t257?: number[]; t259?: number[] }
  const UTIF: {
    decode(buf: ArrayBuffer): Page[];
    decodeImage(buf: ArrayBuffer, page: Page, pages?: Page[]): void;
    toRGBA8(page: Page): Uint8Array;
  };
  export default UTIF;
}
