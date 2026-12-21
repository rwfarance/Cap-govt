// Reads a JPEG's frame header (size, colour channels, coding) by walking its segments,
// without decoding the image. Used by the Worker to vet uploaded photos cheaply, and by the
// PDF writer to embed them.

export interface JpegFrame {
  /** SOF marker: 0xC0 baseline, 0xC1 extended, 0xC2 progressive, others unusual. */
  marker: number;
  precision: number;
  width: number;
  height: number;
  components: number;
  /** True if an APP1 "Exif" segment came before the frame header. */
  exif: boolean;
}

/**
 * Walks the segments from the start of `bytes` up to the first frame header.
 * Returns null if the bytes are not a well-formed JPEG start or end before a frame header.
 */
export function readJpegFrame(bytes: Uint8Array): JpegFrame | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  let exif = false;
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
    if (marker === 0xd9 || marker === 0xda) return null; // end of image or scan data before any frame header
    const len = (bytes[i + 2]! << 8) | bytes[i + 3]!;
    if (len < 2) return null;
    if (marker === 0xe1 && i + 8 <= bytes.length && bytes[i + 4] === 0x45 && bytes[i + 5] === 0x78 && bytes[i + 6] === 0x69 && bytes[i + 7] === 0x66) {
      exif = true; // "Exif"
    }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (i + 10 > bytes.length) return null;
      return {
        marker,
        precision: bytes[i + 4]!,
        height: (bytes[i + 5]! << 8) | bytes[i + 6]!,
        width: (bytes[i + 7]! << 8) | bytes[i + 8]!,
        components: bytes[i + 9]!,
        exif,
      };
    }
    i += 2 + len;
  }
  return null;
}

/** True if a PDF reader can show this frame through DCTDecode as DeviceGray or DeviceRGB. */
export function isPrintableFrame(f: JpegFrame | null): f is JpegFrame {
  return !!f && (f.marker === 0xc0 || f.marker === 0xc1 || f.marker === 0xc2) && f.precision === 8 && (f.components === 1 || f.components === 3) && f.width > 0 && f.height > 0;
}
