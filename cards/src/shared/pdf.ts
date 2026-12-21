// A small PDF writer for the print sheets. No library: the card is drawn as vectors with the
// PDF standard fonts (Helvetica, Helvetica-Bold, Courier-Bold, WinAnsi encoding), exactly as
// in the example print sheet, and the photo is embedded as the JPEG it was saved as.

import type { CardFace } from "./card";
import { CARD_H, CARD_RADIUS, CARD_W, cardOps, circlePath, rrectPath, type Op, type PathSeg } from "./layout";
import { textWidth, winAnsiByte, type FontId } from "./metrics";

export const LETTER_W = 612;
export const LETTER_H = 792;

export interface PrintCard {
  face: CardFace;
  /** JPEG bytes of the photo, or null for the placeholder. */
  photo: Uint8Array | null;
}

export interface PrintOptions {
  eurion: boolean;
}

/** Where the single card sits on a Letter page (same place as the example: centred, 1.5 in from the top). */
export const SINGLE_CARD_POS = { x: (LETTER_W - CARD_W) / 2, y: 531 };
export const FOOTER_SINGLE = "Print at 100% / Actual size (no scaling). Card is 3.375 x 2.125 in (CR80).";
export const FOOTER_SHEET = "Print at 100% / Actual size (no scaling). Cards are 3.375 x 2.125 in (CR80). Cut on the marks.";

/** 8 cards per page: 2 columns x 4 rows with 0.25 in gutters. */
const SHEET = { cols: 2, rows: 4, gap: 18 };
const SHEET_X0 = (LETTER_W - (SHEET.cols * CARD_W + (SHEET.cols - 1) * SHEET.gap)) / 2; // 54
const SHEET_TOP = LETTER_H - (LETTER_H - (SHEET.rows * CARD_H + (SHEET.rows - 1) * SHEET.gap)) / 2; // 729

const FONT_RES: Record<FontId, string> = { H: "F1", HB: "F2", CB: "F3" };
/** Width of the outline drawn around text when the EURion rings are on. */
export const HALO_WIDTH = 1.1;

/** One card centred on a Letter page with crop marks, like the example sheet. */
export async function singleCardPdf(card: PrintCard, opts: PrintOptions): Promise<Uint8Array> {
  const doc = new PdfDoc("CAP Member Card - Print Sheet");
  const { x, y } = SINGLE_CARD_POS;
  let content = drawCard(doc, card, opts, x, y);
  content += cropMarks([x, x + CARD_W], [y, y + CARD_H], x, x + CARD_W, y, y + CARD_H);
  content += footer(FOOTER_SINGLE, y - 25.2);
  doc.addPage(content);
  return doc.build();
}

/** Every card, 8 per Letter page, with crop marks in the margins. */
export async function sheetPdf(cards: PrintCard[], opts: PrintOptions): Promise<Uint8Array> {
  const doc = new PdfDoc("CAP Member Cards - Print Sheets");
  const perPage = SHEET.cols * SHEET.rows;
  for (let start = 0; start < Math.max(cards.length, 1); start += perPage) {
    const pageCards = cards.slice(start, start + perPage);
    let content = "";
    const xs = new Set<number>();
    const ys = new Set<number>();
    pageCards.forEach((card, i) => {
      const col = i % SHEET.cols;
      const row = Math.floor(i / SHEET.cols);
      const x = SHEET_X0 + col * (CARD_W + SHEET.gap);
      const y = SHEET_TOP - CARD_H - row * (CARD_H + SHEET.gap);
      content += drawCard(doc, card, opts, x, y);
      xs.add(x).add(x + CARD_W);
      ys.add(y).add(y + CARD_H);
    });
    if (pageCards.length) {
      const left = SHEET_X0;
      const right = Math.max(...xs);
      const top = SHEET_TOP;
      const bottom = Math.min(...ys);
      content += cropMarks([...xs], [...ys], left, right, bottom, top);
    }
    content += footer(FOOTER_SHEET, 24);
    doc.addPage(content);
  }
  return doc.build();
}

/** Crop marks in line with each cut, just outside the block of cards (0.06 in gap, 0.14 in long). */
function cropMarks(xs: number[], ys: number[], left: number, right: number, bottom: number, top: number): string {
  let s = "0 0 0 RG\n.4 w\n";
  for (const x of xs) {
    s += `n ${n(x)} ${n(bottom - 4.32)} m ${n(x)} ${n(bottom - 14.4)} l S\n`;
    s += `n ${n(x)} ${n(top + 4.32)} m ${n(x)} ${n(top + 14.4)} l S\n`;
  }
  for (const y of ys) {
    s += `n ${n(left - 4.32)} ${n(y)} m ${n(left - 14.4)} ${n(y)} l S\n`;
    s += `n ${n(right + 4.32)} ${n(y)} m ${n(right + 14.4)} ${n(y)} l S\n`;
  }
  return s;
}

function footer(textStr: string, y: number): string {
  const w = textWidth("H", 7, textStr);
  return `.4 .4 .4 rg\nBT /F1 7 Tf 0 Tc 1 0 0 1 ${n((LETTER_W - w) / 2)} ${n(y)} Tm (${pdfString(textStr)}) Tj ET\n`;
}

/** The drawing commands for one card with its bottom-left corner at (x, y). */
function drawCard(doc: PdfDoc, card: PrintCard, opts: PrintOptions, x: number, y: number): string {
  const ops = cardOps(card.face, { eurion: opts.eurion, hasPhoto: !!card.photo });
  let s = `q\n1 0 0 1 ${n(x)} ${n(y)} cm\n`;
  s += `n ${path(rrectPath(0, 0, CARD_W, CARD_H, CARD_RADIUS))} W n\n`;
  for (const op of ops) s += opToPdf(doc, op, card.photo);
  s += "Q\n";
  return s;
}

function opToPdf(doc: PdfDoc, op: Op, photo: Uint8Array | null): string {
  switch (op.t) {
    case "rect":
      return `${rgb(op.fill)} rg\nn ${n(op.x)} ${n(op.y)} ${n(op.w)} ${n(op.h)} re f\n`;
    case "rrect":
      return paint(path(rrectPath(op.x, op.y, op.w, op.h, op.r)), op.fill, op.stroke, op.lw);
    case "circle":
      return paint(path(circlePath(op.cx, op.cy, op.r)), op.fill, op.stroke, op.lw);
    case "path":
      return paint(path(op.d), undefined, op.stroke, op.lw);
    case "text": {
      const show = `/${FONT_RES[op.font]} ${n(op.size)} Tf ${n(op.tc)} Tc 1 0 0 1 ${n(op.x)} ${n(op.y)} Tm (${pdfString(op.text)}) Tj`;
      // Optional halo: the same text stroked (render mode 1) in the background colour, under the fill.
      const halo = op.halo ? `q ${rgb(op.halo)} RG ${n(HALO_WIDTH)} w 1 j BT 1 Tr ${show} ET Q\n` : "";
      return `${halo}${rgb(op.fill)} rg\nBT 0 Tr ${show} ET\n`;
    }
    case "photo": {
      if (!photo) return "";
      const img = doc.image(photo);
      // Cover the frame, centred, like CSS object-fit: cover.
      const scale = Math.max(op.w / img.width, op.h / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      const ix = op.x + (op.w - w) / 2;
      const iy = op.y + (op.h - h) / 2;
      return `q\nn ${path(rrectPath(op.x, op.y, op.w, op.h, op.r))} W n\nq ${n(w)} 0 0 ${n(h)} ${n(ix)} ${n(iy)} cm /${img.name} Do Q\nQ\n`;
    }
  }
}

function paint(p: string, fill?: string, stroke?: string, lw?: number): string {
  let s = "";
  if (fill) s += `${rgb(fill)} rg\n`;
  if (stroke) s += `${rgb(stroke)} RG\n${n(lw ?? 1)} w\n`;
  const opr = fill && stroke ? "B" : fill ? "f" : "S";
  return `${s}n ${p} ${opr}\n`;
}

function path(d: PathSeg[]): string {
  return d
    .map((seg) => {
      switch (seg[0]) {
        case "M":
          return `${n(seg[1])} ${n(seg[2])} m`;
        case "L":
          return `${n(seg[1])} ${n(seg[2])} l`;
        case "C":
          return `${n(seg[1])} ${n(seg[2])} ${n(seg[3])} ${n(seg[4])} ${n(seg[5])} ${n(seg[6])} c`;
        case "Z":
          return "h";
      }
    })
    .join(" ");
}

/** A number for a PDF content stream: up to 4 decimals, no exponent, no "-0". */
export function n(v: number): string {
  const r = Math.round(v * 10000) / 10000;
  if (Object.is(r, -0) || r === 0) return "0";
  return String(r);
}

function rgb(hex: string): string {
  const h = hex.replace("#", "");
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  return c.map(n).join(" ");
}

/** A PDF literal string body in WinAnsi bytes, ASCII only (other bytes as octal escapes). */
export function pdfString(s: string): string {
  let out = "";
  for (const ch of s) {
    const b = winAnsiByte(ch) ?? 0x3f;
    if (b === 0x28 || b === 0x29 || b === 0x5c) out += "\\" + String.fromCharCode(b);
    else if (b < 0x20 || b > 0x7e) out += "\\" + b.toString(8).padStart(3, "0");
    else out += String.fromCharCode(b);
  }
  return out;
}

export interface JpegInfo {
  width: number;
  height: number;
  components: number;
}

/** Reads the size and colour components of a JPEG from its frame header. */
export function jpegInfo(bytes: Uint8Array): JpegInfo {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error("Not a JPEG");
  let i = 2;
  while (i + 3 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = bytes[i + 1]!;
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = (bytes[i + 2]! << 8) | bytes[i + 3]!;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof && i + 9 < bytes.length) {
      return {
        height: (bytes[i + 5]! << 8) | bytes[i + 6]!,
        width: (bytes[i + 7]! << 8) | bytes[i + 8]!,
        components: bytes[i + 9]!,
      };
    }
    i += 2 + len;
  }
  throw new Error("JPEG has no frame header");
}

const enc = new TextEncoder();

class PdfDoc {
  private objects: Uint8Array[][] = [];
  private pages: number[] = [];
  private images = new Map<Uint8Array, { name: string; id: number; width: number; height: number }>();
  private pending: Array<{ id: number; content: string }> = [];
  private pageContent = new Map<number, number>();
  private readonly pagesId: number;
  private readonly fontIds: number[];
  private readonly infoId: number;

  constructor(title: string) {
    this.pagesId = this.reserve();
    this.infoId = this.add(`<< /Title (${pdfString(title)}) /Producer (CAP Cards) /Creator (cards.capgov.workers.dev) >>`);
    this.fontIds = ["Helvetica", "Helvetica-Bold", "Courier-Bold"].map((f) =>
      this.add(`<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`),
    );
  }

  image(bytes: Uint8Array): { name: string; width: number; height: number } {
    const known = this.images.get(bytes);
    if (known) return known;
    const info = jpegInfo(bytes);
    const cs = info.components === 1 ? "/DeviceGray" : info.components === 3 ? "/DeviceRGB" : null;
    if (!cs) throw new Error("Photo must be an RGB or greyscale JPEG");
    const id = this.addStream(
      `/Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /DCTDecode`,
      bytes,
    );
    const entry = { name: `Im${this.images.size + 1}`, id, width: info.width, height: info.height };
    this.images.set(bytes, entry);
    return entry;
  }

  addPage(content: string): void {
    const contentId = this.reserve();
    this.pending.push({ id: contentId, content });
    const pageId = this.reserve();
    this.pages.push(pageId);
    // Page dictionaries are written in build(), once every image on every page is known.
    this.pageContent.set(pageId, contentId);
  }

  async build(): Promise<Uint8Array> {
    for (const { id, content } of this.pending) {
      const raw = enc.encode(content) as Uint8Array<ArrayBuffer>;
      const packed = await deflate(raw);
      if (packed) this.setStream(id, "/Filter /FlateDecode", packed);
      else this.setStream(id, "", raw);
    }
    const xobjects = [...this.images.values()].map((im) => `/${im.name} ${im.id} 0 R`).join(" ");
    const resources =
      `<< /Font << /F1 ${this.fontIds[0]} 0 R /F2 ${this.fontIds[1]} 0 R /F3 ${this.fontIds[2]} 0 R >>` +
      (xobjects ? ` /XObject << ${xobjects} >>` : "") +
      ` /ProcSet [/PDF /Text /ImageB /ImageC] >>`;
    for (const pageId of this.pages) {
      this.set(
        pageId,
        `<< /Type /Page /Parent ${this.pagesId} 0 R /MediaBox [0 0 ${LETTER_W} ${LETTER_H}] /Resources ${resources} /Contents ${this.pageContent.get(pageId)} 0 R >>`,
      );
    }
    this.set(this.pagesId, `<< /Type /Pages /Kids [${this.pages.map((p) => `${p} 0 R`).join(" ")}] /Count ${this.pages.length} >>`);
    const catalogId = this.add(`<< /Type /Catalog /Pages ${this.pagesId} 0 R >>`);

    const chunks: Uint8Array[] = [enc.encode("%PDF-1.4\n"), new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])];
    let offset = chunks.reduce((a, c) => a + c.length, 0);
    const offsets: number[] = [];
    this.objects.forEach((parts, i) => {
      offsets.push(offset);
      const head = enc.encode(`${i + 1} 0 obj\n`);
      const tail = enc.encode("\nendobj\n");
      for (const p of [head, ...parts, tail]) {
        chunks.push(p);
        offset += p.length;
      }
    });
    const xref =
      `xref\n0 ${this.objects.length + 1}\n0000000000 65535 f \n` +
      offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("") +
      `trailer\n<< /Size ${this.objects.length + 1} /Root ${catalogId} 0 R /Info ${this.infoId} 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
    chunks.push(enc.encode(xref));
    const total = chunks.reduce((a, c) => a + c.length, 0);
    const out = new Uint8Array(total);
    let p = 0;
    for (const c of chunks) {
      out.set(c, p);
      p += c.length;
    }
    return out;
  }

  private reserve(): number {
    this.objects.push([]);
    return this.objects.length;
  }

  private add(dict: string): number {
    const id = this.reserve();
    this.set(id, dict);
    return id;
  }

  private set(id: number, dict: string): void {
    this.objects[id - 1] = [enc.encode(dict)];
  }

  private addStream(dictBody: string, data: Uint8Array): number {
    const id = this.reserve();
    this.setStream(id, dictBody, data);
    return id;
  }

  private setStream(id: number, dictBody: string, data: Uint8Array): void {
    this.objects[id - 1] = [enc.encode(`<< ${dictBody} /Length ${data.length} >>\nstream\n`), data, enc.encode("\nendstream")];
  }
}

/** zlib-deflates bytes for a FlateDecode stream, or returns null where CompressionStream is missing. */
async function deflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
