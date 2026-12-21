// Photo handling in the browser: load a picked file, crop it to the card's photo frame with
// zoom and position, and encode it as a 624 x 800 JPEG (base64) for upload and printing.

import { PHOTO_MAX_BYTES, PHOTO_PX } from "../src/shared/card";
import { stripJpegMetadata } from "../src/shared/jpeg";

export interface Crop {
  zoom: number; // 1 = the whole frame just covered; up to 3
  x: number; // -1 (show left edge) .. 1 (show right edge)
  y: number; // -1 (show top) .. 1 (show bottom)
}

export const DEFAULT_CROP: Crop = { zoom: 1, x: 0, y: 0 };

/**
 * Loads an image file (or a blob) as a decoded <img>, with EXIF rotation applied by the browser.
 * In Chromium a JPEG with a good header but broken image data still fires onload and resolves
 * decode(), then draws as nothing; createImageBitmap is what refuses it, so it is tried first
 * (except for SVG, which createImageBitmap can't take from a blob).
 */
export async function loadImage(src: Blob): Promise<HTMLImageElement> {
  if (src.type !== "image/svg+xml") {
    try {
      (await createImageBitmap(src)).close();
    } catch {
      throw new Error("That picture can't be opened, or the file is incomplete. Choose another.");
    }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(src);
    const img = new Image();
    const fail = () => {
      URL.revokeObjectURL(url);
      reject(new Error("That file isn't a picture this browser can open."));
    };
    img.onload = () => {
      img.decode().then(() => {
        resolve(img);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, fail);
    };
    img.onerror = fail;
    img.src = url;
  });
}

/** Draws the cropped photo onto a 624 x 800 canvas. */
export function cropToCanvas(img: HTMLImageElement, crop: Crop, canvas = document.createElement("canvas")): HTMLCanvasElement {
  canvas.width = PHOTO_PX.w;
  canvas.height = PHOTO_PX.h;
  const ctx = canvas.getContext("2d")!;
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const scale = Math.max(PHOTO_PX.w / iw, PHOTO_PX.h / ih) * crop.zoom;
  const dw = iw * scale;
  const dh = ih * scale;
  const dx = (PHOTO_PX.w - dw) * ((1 + crop.x) / 2);
  const dy = (PHOTO_PX.h - dh) * ((1 + crop.y) / 2);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, PHOTO_PX.w, PHOTO_PX.h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, dx, dy, dw, dh);
  return canvas;
}

/**
 * Encodes the cropped photo as a JPEG under the upload limit, returned as base64. Exif and XMP
 * blocks some browsers add (Safari) are dropped: the pixels are already upright.
 */
export async function canvasToJpegBase64(canvas: HTMLCanvasElement): Promise<string> {
  for (const quality of [0.9, 0.82, 0.72, 0.6, 0.5]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
    if (!blob) break;
    const bytes = stripJpegMetadata(new Uint8Array(await blob.arrayBuffer()));
    if (bytes.length <= PHOTO_MAX_BYTES) return bytesToBase64(bytes);
  }
  throw new Error("Couldn't make a small enough photo. Try another picture.");
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
