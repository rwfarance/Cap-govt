// Builds small JPEG files segment by segment for tests: the header walk only looks at segment
// structure, so the tables and scan data don't need to decode to a real picture.

export interface FakeJpegOptions {
  w?: number;
  h?: number;
  /** SOF marker, 0xC0 baseline by default. */
  marker?: number;
  components?: number;
  /** Leave out the quantization (DQT) and Huffman (DHT) tables. */
  noTables?: boolean;
  /** Stop after the frame header: no scan, no end-of-image marker. */
  headerOnly?: boolean;
  /** Leave off the end-of-image marker (a cut-off file). */
  noEnd?: boolean;
  /** An APP1 Exif block. orientation undefined = no Orientation tag (as Safari writes). */
  exif?: { orientation?: number; afterFrame?: boolean; littleEndian?: boolean; broken?: boolean; padByte?: number };
  /** Bytes of scan data (zeros). */
  scanBytes?: number;
}

function seg(marker: number, data: number[]): number[] {
  const len = data.length + 2;
  return [0xff, marker, len >> 8, len & 255, ...data];
}

function exifBlock(o: NonNullable<FakeJpegOptions["exif"]>): number[] {
  const le = !!o.littleEndian;
  const u16 = (v: number) => (le ? [v & 255, v >> 8] : [v >> 8, v & 255]);
  const u32 = (v: number) => (le ? [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24] : [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
  const entries: number[][] = [];
  if (o.orientation !== undefined) entries.push([...u16(0x0112), ...u16(3), ...u32(1), ...u16(o.orientation), 0, 0]);
  // An Exif sub-IFD pointer, like the ColorSpace/PixelXDimension block Safari writes.
  entries.push([...u16(0x8769), ...u16(4), ...u32(1), ...u32(26 + entries.length * 12)]);
  const tiff = [...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(o.broken ? 41 : 42), ...u32(8), ...u16(entries.length), ...entries.flat(), ...u32(0)];
  return [0x45, 0x78, 0x69, 0x66, 0, o.padByte ?? 0, ...tiff];
}

export function fakeJpeg(opts: FakeJpegOptions = {}): Uint8Array {
  const w = opts.w ?? 624;
  const h = opts.h ?? 800;
  const comps = opts.components ?? 3;
  const out: number[] = [0xff, 0xd8];
  out.push(...seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00]));
  if (opts.exif && !opts.exif.afterFrame) out.push(...seg(0xe1, exifBlock(opts.exif)));
  if (!opts.noTables) out.push(...seg(0xdb, [0x00, ...Array(64).fill(1)]));
  const sof = [0x08, h >> 8, h & 255, w >> 8, w & 255, comps];
  for (let c = 1; c <= comps; c++) sof.push(c, 0x11, c === 1 ? 0 : 1);
  out.push(...seg(opts.marker ?? 0xc0, sof));
  if (opts.exif?.afterFrame) out.push(...seg(0xe1, exifBlock(opts.exif)));
  if (opts.headerOnly) return new Uint8Array(out);
  if (!opts.noTables) out.push(...seg(0xc4, [0x00, ...Array(16).fill(0)]));
  const sos = [comps];
  for (let c = 1; c <= comps; c++) sos.push(c, c === 1 ? 0x00 : 0x11);
  sos.push(0x00, 0x3f, 0x00);
  out.push(...seg(0xda, sos));
  out.push(...Array(opts.scanBytes ?? 32).fill(0));
  if (!opts.noEnd) out.push(0xff, 0xd9);
  return new Uint8Array(out);
}

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
