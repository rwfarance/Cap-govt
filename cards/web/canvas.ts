// Draws a card on a <canvas> from the same drawing operations the PDF uses (src/shared/layout.ts).
// Text is placed one character at a time at the Helvetica/Courier widths, in Arimo and Cousine
// (same widths), so the preview matches the printed card.

import type { CardFace, CardStatus } from "../src/shared/card";
import { CARD_H, CARD_RADIUS, CARD_W, cardOps, rrectPath, type PathSeg } from "../src/shared/layout";
import { charWidth, type FontId } from "../src/shared/metrics";
import { HALO_WIDTH } from "../src/shared/pdf";

const FAMILY: Record<FontId, string> = {
  H: `400 SIZEpx Arimo, "Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif`,
  HB: `700 SIZEpx Arimo, "Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif`,
  CB: `700 SIZEpx Cousine, "Courier New", Courier, "Liberation Mono", monospace`,
};

let fontsReady: Promise<void> | null = null;

/** Waits (at most 3 s) for the card fonts so the first drawing uses them. */
export function loadCardFonts(): Promise<void> {
  fontsReady ??= Promise.race([
    Promise.all([
      document.fonts.load("400 12px Arimo"),
      document.fonts.load("700 12px Arimo"),
      document.fonts.load("700 12px Cousine"),
    ]).then(() => undefined),
    new Promise<void>((r) => setTimeout(r, 3000)),
  ]).catch(() => undefined);
  return fontsReady;
}

export type PhotoSource = HTMLImageElement | HTMLCanvasElement | ImageBitmap | null;

/** The words stamped across a card that isn't approved (none for an approved card). */
export function stampFor(status: CardStatus | undefined): string | undefined {
  return status === "pending" ? "NOT APPROVED YET" : status === "rejected" ? "NOT APPROVED" : undefined;
}

/** Draws the card filling the canvas (which should have the card's 243:153 shape). */
/**
 * Draws the card. `stamp` (for a card that isn't approved) is written across the face on a band,
 * so a screenshot can't pass as a valid card; the printed PDF never has it (only approved cards print).
 */
export function drawCard(canvas: HTMLCanvasElement, face: CardFace, photo: PhotoSource, eurion: boolean, stamp?: string): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const s = canvas.width / CARD_W;
  const Y = (y: number) => CARD_H - y;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(s, 0, 0, s, 0, 0);
  ctx.save();
  tracePath(ctx, rrectPath(0, 0, CARD_W, CARD_H, CARD_RADIUS), Y);
  ctx.clip();

  for (const op of cardOps(face, { eurion, hasPhoto: !!photo })) {
    switch (op.t) {
      case "rect":
        ctx.fillStyle = op.fill;
        ctx.fillRect(op.x, Y(op.y + op.h), op.w, op.h);
        break;
      case "rrect":
        tracePath(ctx, rrectPath(op.x, op.y, op.w, op.h, op.r), Y);
        paint(ctx, op.fill, op.stroke, op.lw);
        break;
      case "circle":
        ctx.beginPath();
        ctx.arc(op.cx, Y(op.cy), op.r, 0, Math.PI * 2);
        paint(ctx, op.fill, op.stroke, op.lw);
        break;
      case "path":
        tracePath(ctx, op.d, Y);
        paint(ctx, undefined, op.stroke, op.lw);
        break;
      case "text": {
        ctx.font = FAMILY[op.font].replace("SIZE", String(op.size));
        ctx.textBaseline = "alphabetic";
        const chars: Array<[string, number]> = [];
        let x = op.x;
        for (const ch of op.text) {
          chars.push([ch, x]);
          x += (charWidth(op.font, ch) * op.size) / 1000 + op.tc;
        }
        if (op.halo) {
          ctx.save();
          ctx.strokeStyle = op.halo;
          ctx.lineWidth = HALO_WIDTH;
          ctx.lineJoin = "round";
          for (const [ch, cx] of chars) ctx.strokeText(ch, cx, Y(op.y));
          ctx.restore();
        }
        ctx.fillStyle = op.fill;
        for (const [ch, cx] of chars) ctx.fillText(ch, cx, Y(op.y));
        break;
      }
      case "photo": {
        if (!photo) break;
        const iw = "naturalWidth" in photo ? photo.naturalWidth : photo.width;
        const ih = "naturalHeight" in photo ? photo.naturalHeight : photo.height;
        if (!iw || !ih) break;
        ctx.save();
        tracePath(ctx, rrectPath(op.x, op.y, op.w, op.h, op.r), Y);
        ctx.clip();
        const scale = Math.max(op.w / iw, op.h / ih);
        const w = iw * scale;
        const h = ih * scale;
        ctx.drawImage(photo, op.x + (op.w - w) / 2, Y(op.y + op.h) + (op.h - h) / 2, w, h);
        ctx.restore();
        break;
      }
    }
  }
  if (stamp) drawStamp(ctx, stamp);
  ctx.restore();
}

/** A diagonal band across the card's middle, in card units (243 x 153), inside the card's clip. */
function drawStamp(ctx: CanvasRenderingContext2D, text: string): void {
  ctx.save();
  ctx.translate(CARD_W / 2, CARD_H / 2);
  ctx.rotate(-0.32);
  ctx.fillStyle = "rgba(164, 39, 28, 0.88)";
  ctx.fillRect(-CARD_W, -13, CARD_W * 2, 26);
  ctx.fillStyle = "#ffffff";
  ctx.font = FAMILY.HB.replace("SIZE", "13");
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 0, 1);
  ctx.restore();
}

function tracePath(ctx: CanvasRenderingContext2D, d: PathSeg[], Y: (y: number) => number): void {
  ctx.beginPath();
  for (const seg of d) {
    if (seg[0] === "M") ctx.moveTo(seg[1], Y(seg[2]));
    else if (seg[0] === "L") ctx.lineTo(seg[1], Y(seg[2]));
    else if (seg[0] === "C") ctx.bezierCurveTo(seg[1], Y(seg[2]), seg[3], Y(seg[4]), seg[5], Y(seg[6]));
    else ctx.closePath();
  }
}

function paint(ctx: CanvasRenderingContext2D, fill?: string, stroke?: string, lw?: number): void {
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw ?? 1;
    ctx.lineJoin = "miter";
    ctx.lineCap = "butt";
    ctx.stroke();
  }
}

/** Sizes a canvas's backing store to its displayed width (sharp on high-DPI screens). */
export function fitCanvas(canvas: HTMLCanvasElement, maxRatio = 3): void {
  const cssW = canvas.clientWidth || CARD_W * 2;
  const ratio = Math.min(window.devicePixelRatio || 1, maxRatio);
  const w = Math.round(cssW * ratio);
  const h = Math.round((w * CARD_H) / CARD_W);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
}
