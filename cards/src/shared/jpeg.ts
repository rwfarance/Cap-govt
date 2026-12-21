// Reads a JPEG's header (size, colour channels, coding, Exif rotation) by walking its segments up to
// the first scan, without decoding the image. Used by the Worker to vet uploaded photos cheaply, by
// the PDF writer to embed them, and by the page to drop metadata before upload.

export interface JpegFrame {
  /** SOF marker: 0xC0 baseline, 0xC1 extended, 0xC2 progressive, others unusual. */
  marker: number;
  precision: number;
  width: number;
  height: number;
  components: number;
  /** Exif Orientation (1-8); 0 when there is no Exif or no Orientation tag; -1 when an Exif block can't be read. */
  orientation: number;
  /** True if quantization (DQT) and Huffman (DHT) tables both came before the first scan. */
  tables: boolean;
}

const SOS = 0xda;
const EOI = 0xd9;

function isFrameMarker(m: number): boolean {
  return m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
}

/**
 * True for an APP1 segment whose data starts with "Exif\0". The next (pad) byte is skipped whatever
 * it holds, as browsers do: requiring it to be 0 would let a rotation through that they apply.
 */
function isExif(b: Uint8Array, i: number, end: number): boolean {
  return i + 10 <= end && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66 && b[i + 8] === 0;
}

/** The Orientation tag of the TIFF block in b[start, end): 1-8, 0 if absent, -1 if unreadable. */
function tiffOrientation(b: Uint8Array, start: number, end: number): number {
  if (end - start < 8) return -1;
  const le = b[start] === 0x49 && b[start + 1] === 0x49; // "II"
  const be = b[start] === 0x4d && b[start + 1] === 0x4d; // "MM"
  if (!le && !be) return -1;
  const u16 = (o: number) => (le ? b[o]! | (b[o + 1]! << 8) : (b[o]! << 8) | b[o + 1]!);
  const u32 = (o: number) => (le ? (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0 : ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0);
  if (u16(start + 2) !== 42) return -1;
  const ifd = start + u32(start + 4);
  if (ifd < start + 8 || ifd + 2 > end) return -1;
  const count = u16(ifd);
  for (let k = 0; k < count; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > end) return -1;
    if (u16(e) === 0x0112) return u16(e + 2) === 3 ? u16(e + 8) : -1; // SHORT; the value sits in the first 2 bytes
  }
  return 0;
}

/**
 * Walks the segments from the start of `bytes` to the first scan (SOS) and returns the frame header
 * found on the way, with the first Exif block's Orientation. Returns null if the bytes are not a
 * well-formed JPEG start, or end (or reach the end-of-image) before a frame header and a scan.
 */
export function readJpegFrame(bytes: Uint8Array): JpegFrame | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  let frame: Omit<JpegFrame, "orientation" | "tables"> | null = null;
  let orientation: number | null = null;
  let dqt = false;
  let dht = false;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1]!;
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2; // markers without a length
      continue;
    }
    if (marker === EOI) return null;
    if (marker === SOS) {
      if (!frame) return null; // scan data before any frame header
      return { ...frame, orientation: orientation ?? 0, tables: dqt && dht };
    }
    const len = (bytes[i + 2]! << 8) | bytes[i + 3]!;
    const end = i + 2 + len;
    if (len < 2 || end > bytes.length) return null;
    if (marker === 0xdb) dqt = true;
    else if (marker === 0xc4) dht = true;
    else if (marker === 0xe1 && orientation === null && isExif(bytes, i, end)) orientation = tiffOrientation(bytes, i + 10, end);
    else if (isFrameMarker(marker)) {
      if (frame || len < 8) return null; // a second frame header, or a short one
      frame = {
        marker,
        precision: bytes[i + 4]!,
        height: (bytes[i + 5]! << 8) | bytes[i + 6]!,
        width: (bytes[i + 7]! << 8) | bytes[i + 8]!,
        components: bytes[i + 9]!,
      };
    }
    i = end;
  }
  return null;
}

/**
 * True if a PDF reader can show this frame through DCTDecode as DeviceGray or DeviceRGB, upright:
 * PDF readers ignore Exif, so a rotated photo would print differently from the screen.
 */
export function isPrintableFrame(f: JpegFrame | null): f is JpegFrame {
  return (
    !!f &&
    (f.marker === 0xc0 || f.marker === 0xc1 || f.marker === 0xc2) &&
    f.precision === 8 &&
    (f.components === 1 || f.components === 3) &&
    f.width > 0 &&
    f.height > 0 &&
    f.tables &&
    (f.orientation === 0 || f.orientation === 1)
  );
}

/**
 * Removes APP1 (Exif, XMP) and APP13 (Photoshop) segments before the first scan; everything else,
 * including the image data, is kept byte for byte. Returns the input unchanged if it can't be walked.
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const keep: Array<[number, number]> = [[0, 2]];
  let dropped = false;
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return bytes;
    const marker = bytes[i + 1]!;
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      keep.push([i, i + 2]);
      i += 2;
      continue;
    }
    if (marker === EOI) return bytes;
    if (marker === SOS) {
      if (!dropped) return bytes;
      keep.push([i, bytes.length]);
      const out = new Uint8Array(keep.reduce((s, [a, b]) => s + b - a, 0));
      let o = 0;
      for (const [a, b] of keep) {
        out.set(bytes.subarray(a, b), o);
        o += b - a;
      }
      return out;
    }
    const end = i + 2 + ((bytes[i + 2]! << 8) | bytes[i + 3]!);
    if (end < i + 4 || end > bytes.length) return bytes;
    if (marker === 0xe1 || marker === 0xed) dropped = true;
    else keep.push([i, end]);
    i = end;
  }
  return bytes;
}
