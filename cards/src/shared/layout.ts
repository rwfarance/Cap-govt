// The card face as a list of drawing operations, in points, y up, origin at the card's
// bottom-left corner. Positions, sizes and colours are copied from the content stream of the
// example print sheet (CAP-member-card-print-letter.pdf, made with ReportLab), so the PDF and
// the on-screen preview (web/canvas.ts) both draw exactly that card.

import type { CardFace } from "./card";
import { encodeDigits, QUIET_MODULES } from "./code128";
import { EURION_COLOR, eurionRings, RING_LINE_WIDTH, RING_STROKE_R } from "./eurion";
import { textWidth, type FontId } from "./metrics";

/** CR80 card: 3.375 x 2.125 in. */
export const CARD_W = 243;
export const CARD_H = 153;
export const CARD_RADIUS = 9;

export type PathSeg = ["M", number, number] | ["L", number, number] | ["C", number, number, number, number, number, number] | ["Z"];

export type Op =
  | { t: "rrect"; x: number; y: number; w: number; h: number; r: number; fill?: string; stroke?: string; lw?: number }
  | { t: "rect"; x: number; y: number; w: number; h: number; fill: string }
  | { t: "circle"; cx: number; cy: number; r: number; fill?: string; stroke?: string; lw?: number }
  | { t: "path"; d: PathSeg[]; stroke: string; lw: number }
  | { t: "text"; x: number; y: number; text: string; font: FontId; size: number; tc: number; fill: string; halo?: string }
  | { t: "photo"; x: number; y: number; w: number; h: number; r: number };

const C = {
  bg: "#2f4d42",
  deco: "#3d5b4f",
  muted: "#a9b8af",
  line: "#5a7267",
  pill: "#2a4439",
  white: "#ffffff",
  bar: "#111111",
  placeholder: "#3a5a4e",
};

const LEFT = 12.24;
const RIGHT = 230.76;
const NAME_X = 68.3712;
const NAME_SIZE = 11.5;
const NAME_MIN_SIZE = 7;

/** Barcode box (white, rounded) and bars, from the example; the module is narrowed slightly
 * so the quiet zone on each side is the full 10 modules the Code 128 standard asks for. */
const BAR_BOX = { x: 137.988, y: 7.2, w: 92.772, h: 27.36, r: 2.16 };
const BAR_Y = 10.08;
const BAR_H = 21.6;

export interface LayoutOptions {
  eurion: boolean;
  hasPhoto: boolean;
}

export function cardOps(face: CardFace, opts: LayoutOptions): Op[] {
  const ops: Op[] = [];
  ops.push({ t: "rect", x: 0, y: 0, w: CARD_W, h: CARD_H, fill: C.bg });
  ops.push({ t: "circle", cx: 221.4, cy: 149.4, r: 44.64, stroke: C.deco, lw: 0.6 });
  ops.push({ t: "circle", cx: 221.4, cy: 149.4, r: 28.8, stroke: C.deco, lw: 0.6 });

  if (opts.eurion) {
    for (const [cx, cy] of eurionRings()) {
      ops.push({ t: "circle", cx, cy, r: RING_STROKE_R, stroke: EURION_COLOR, lw: RING_LINE_WIDTH });
    }
  }

  ops.push(text(LEFT, 133.56, "CAP MEMBER CARD", "H", 6.2, 1.5, C.muted));

  // Shield with a check mark (top right).
  ops.push({
    t: "path",
    stroke: C.white,
    lw: 0.8,
    d: [
      ["M", 226.08, 139.32],
      ["L", 230.76, 137.376],
      ["L", 230.76, 133.38],
      ["C", 230.76, 130.68, 226.08, 128.52, 226.08, 128.52],
      ["C", 226.08, 128.52, 221.4, 130.68, 221.4, 133.38],
      ["L", 221.4, 137.376],
      ["Z"],
    ],
  });
  ops.push({ t: "path", stroke: C.white, lw: 0.8, d: [["M", 224.0208, 133.92], ["L", 225.612, 132.3], ["L", 228.3264, 135.54]] });

  // Photo frame.
  const photo = { x: 12.24, y: 63.72, w: 46.0512, h: 59.04, r: 4.32 };
  if (opts.hasPhoto) {
    ops.push({ t: "photo", ...photo });
  } else {
    ops.push({ t: "rrect", ...photo, fill: C.placeholder });
    // A simple head-and-shoulders outline.
    ops.push({ t: "circle", cx: 35.2656, cy: 99, r: 6.5, stroke: C.muted, lw: 0.8 });
    ops.push({
      t: "path",
      stroke: C.muted,
      lw: 0.8,
      d: [["M", 23.5, 78], ["C", 23.5, 86.5, 28.5, 90, 35.2656, 90], ["C", 42, 90, 47, 86.5, 47, 78]],
    });
  }
  ops.push({ t: "rrect", ...photo, stroke: C.line, lw: 0.8 });

  // Name: shrinks to fit the space to the right edge, then is cut with an ellipsis.
  const nameMax = RIGHT - NAME_X;
  let size = NAME_SIZE;
  let name = face.name;
  const full = textWidth("HB", NAME_SIZE, name);
  if (full > nameMax) {
    // Width scales linearly with size, so this size fits exactly; the floor keeps rounding from
    // making it a hair too wide. Only a name that doesn't fit even at the minimum size is cut.
    size = Math.max(NAME_MIN_SIZE, Math.floor(((NAME_SIZE * nameMax) / full) * 1000) / 1000);
    const chars = [...name];
    while (chars.length > 1 && textWidth("HB", size, name) > nameMax + 1e-6) {
      chars.splice(chars[chars.length - 1] === "\u2026" ? -2 : -1, 2, "\u2026");
      while (chars.length > 1 && chars[chars.length - 2] === " ") chars.splice(-2, 1);
      name = chars.join("");
    }
  }
  ops.push(text(NAME_X, 111.24, name, "HB", size, 0, C.white));

  // Rank pill: dot, then "FOUNDER  ·  TIER I".
  const pillText = `${face.rank.title.toUpperCase()}  \u00b7  TIER ${face.rank.tier}`;
  const pillW = 12.24 + textWidth("HB", 5.6, pillText, 1.1) + 6.48;
  ops.push({ t: "rrect", x: NAME_X, y: 90.36, w: pillW, h: 12.24, r: 6.12, fill: C.pill, stroke: C.line, lw: 0.7 });
  ops.push({ t: "circle", cx: NAME_X + 7.2, cy: 96.48, r: 2.016, fill: face.rank.dot });
  ops.push(text(NAME_X + 12.24, 95.04, pillText, "HB", 5.6, 1.1, C.white));

  ops.push(text(NAME_X, 80.28, "ACCESS CARD \u00b7 PRESENT AT ANY CAP OFFICE", "H", 4.6, 0.8, C.muted));

  ops.push({ t: "path", stroke: C.line, lw: 0.5, d: [["M", LEFT, 56.16], ["L", RIGHT, 56.16]] });

  const colW = (RIGHT - LEFT) / 4;
  const cols: Array<[string, string]> = [
    ["DATE OF BIRTH", face.dob],
    ["AGE", face.age],
    ["ISSUED", face.issued],
    ["EXPIRES", face.expires],
  ];
  cols.forEach(([label, value], i) => {
    const x = LEFT + i * colW;
    ops.push(text(x, 46.8, label, "H", 4.6, 0.9, C.muted));
    ops.push(text(x, 37.44, value, "H", 7.2, 0, C.white));
  });

  ops.push(text(LEFT, 21.6, "UNIQUE MEMBER NUMBER", "H", 4.6, 0.9, C.muted));
  ops.push(text(LEFT, 10.08, face.code, "CB", 9.5, 1.6, C.white));

  // Barcode: the member number in Code 128.
  ops.push({ t: "rrect", ...BAR_BOX, fill: C.white });
  if (opts.eurion) {
    // Keep the rings off the lettering: outline every text in the card's green first.
    for (const op of ops) if (op.t === "text") op.halo = C.bg;
  }
  if (/^\d+$/.test(face.code)) {
    const bc = encodeDigits(face.code);
    const module = BAR_BOX.w / (bc.modules + 2 * QUIET_MODULES);
    const x0 = BAR_BOX.x + (BAR_BOX.w - bc.modules * module) / 2;
    for (const [start, width] of bc.bars) {
      ops.push({ t: "rect", x: x0 + start * module, y: BAR_Y, w: width * module, h: BAR_H, fill: C.bar });
    }
  }
  return ops;
}

function text(x: number, y: number, s: string, font: FontId, size: number, tc: number, fill: string): Op {
  return { t: "text", x, y, text: s, font, size, tc, fill };
}

/** Bezier control distance for a quarter circle. */
export const KAPPA = 0.5522847498;

/** A rounded rectangle as path segments (y up). */
export function rrectPath(x: number, y: number, w: number, h: number, r: number): PathSeg[] {
  const k = r * (1 - KAPPA);
  return [
    ["M", x + r, y],
    ["L", x + w - r, y],
    ["C", x + w - k, y, x + w, y + k, x + w, y + r],
    ["L", x + w, y + h - r],
    ["C", x + w, y + h - k, x + w - k, y + h, x + w - r, y + h],
    ["L", x + r, y + h],
    ["C", x + k, y + h, x, y + h - k, x, y + h - r],
    ["L", x, y + r],
    ["C", x, y + k, x + k, y, x + r, y],
    ["Z"],
  ];
}

/** A circle as four Bezier curves (y up). */
export function circlePath(cx: number, cy: number, r: number): PathSeg[] {
  const k = r * KAPPA;
  return [
    ["M", cx + r, cy],
    ["C", cx + r, cy + k, cx + k, cy + r, cx, cy + r],
    ["C", cx - k, cy + r, cx - r, cy + k, cx - r, cy],
    ["C", cx - r, cy - k, cx - k, cy - r, cx, cy - r],
    ["C", cx + k, cy - r, cx + r, cy - k, cx + r, cy],
    ["Z"],
  ];
}
