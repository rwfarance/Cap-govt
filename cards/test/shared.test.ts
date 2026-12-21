import { describe, expect, it } from "vitest";
import { checkPin, hashPin, signToken, verifyToken } from "../src/auth";
import { cardFace, searchKey, validateFields } from "../src/shared/card";
import { encodeDigits } from "../src/shared/code128";
import { addMonths, ageOn, expiresOn, formatYmd, parseYmd } from "../src/shared/dates";
import { eurionRings, RING_OUTER_R } from "../src/shared/eurion";
import { CARD_H, CARD_W, cardOps } from "../src/shared/layout";
import { isWinAnsi, textWidth } from "../src/shared/metrics";
import { FOOTER_SINGLE, jpegInfo, pdfString, sheetPdf, singleCardPdf } from "../src/shared/pdf";
import { RANKS, rankOf } from "../src/shared/ranks";
import { fakeJpeg } from "./jpeg-fixture";

const ymd = (s: string) => parseYmd(s)!;

describe("dates", () => {
  it("adds 6 months, clamping to the end of the month", () => {
    expect(addMonths(ymd("2026-11-11"), 6)).toEqual(ymd("2027-05-11"));
    expect(addMonths(ymd("2026-08-31"), 6)).toEqual(ymd("2027-02-28"));
    expect(addMonths(ymd("2027-08-31"), 6)).toEqual(ymd("2028-02-29"));
    expect(addMonths(ymd("2026-07-15"), 6)).toEqual(ymd("2027-01-15"));
  });
  it("expires 6 months after the last renewal, else after registration", () => {
    // The example card: issued Nov 11, 2026, renewed Nov 11, 2027 -> expires May 11, 2028.
    expect(formatYmd(expiresOn(ymd("2026-11-11"), ymd("2027-11-11")))).toBe("May 11, 2028");
    expect(formatYmd(expiresOn(ymd("2026-11-11"), null))).toBe("May 11, 2027");
  });
  it("works out age and formats like the app", () => {
    expect(ageOn(ymd("2012-03-08"), ymd("2026-03-07"))).toBe(13);
    expect(ageOn(ymd("2012-03-08"), ymd("2026-03-08"))).toBe(14);
    expect(ageOn(ymd("2012-02-29"), ymd("2026-02-28"))).toBe(13);
    expect(formatYmd(ymd("2012-03-08"))).toBe("Mar 8, 2012");
  });
  it("rejects impossible dates", () => {
    expect(parseYmd("2026-02-30")).toBeNull();
    expect(parseYmd("2026-13-01")).toBeNull();
    expect(parseYmd("26-1-1")).toBeNull();
    expect(parseYmd("2028-02-29")).not.toBeNull();
  });
});

describe("card fields", () => {
  const today = ymd("2026-12-21");
  const good = { code: "5550100200300", full_name: "  Avery   Sample ", rank: "founder", dob: "2012-03-08", registered: "2026-11-11", renewed: "2027-11-11" };
  it("accepts and cleans a valid card", () => {
    const r = validateFields(good, today);
    expect(r.ok && r.fields.full_name).toBe("Avery Sample");
  });
  it("names each bad field", () => {
    const r = validateFields(
      { code: "12345", full_name: "Emoji 😀", rank: "king", dob: "2030-01-01", registered: "2026-11-11", renewed: "2025-01-01" },
      today,
    );
    expect(r.ok).toBe(false);
    // A 2030 birth date also makes the 2026 registration invalid (before birth).
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["code", "dob", "full_name", "rank", "registered", "renewed"]);
  });
  it("prints the dates the way the example card does", () => {
    const f = cardFace({ ...good, renewed: "2027-11-11" }, today);
    expect(f).toMatchObject({ dob: "Mar 8, 2012", age: "14 years", issued: "Nov 11, 2026", expires: "May 11, 2028" });
    expect(f.rank.title).toBe("Founder");
  });
});

describe("ranks", () => {
  it("has the 12 ranks in order, unknown -> Resident", () => {
    expect(RANKS.map((r) => r.tier)).toEqual(["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"]);
    expect(rankOf("nope").key).toBe("resident");
  });
});

describe("Code 128", () => {
  // During development the 13-digit output was also checked bar for bar against the example print
  // sheet, and e2e/check_pdf.py decodes every printed barcode with zxing-cpp.
  it("encodes 13 digits as Start C, 6 pairs, Code B + last digit, checksum, Stop", () => {
    const bc = encodeDigits("5550100200300");
    const check = (105 + 55 * 1 + 50 * 2 + 10 * 3 + 2 * 4 + 0 * 5 + 30 * 6 + 100 * 7 + 16 * 8) % 103;
    expect(bc.values).toEqual([105, 55, 50, 10, 2, 0, 30, 100, 16, check, 106]);
    expect(bc.modules).toBe(123);
    expect(bc.bars).toHaveLength(34); // 3 bars per symbol, 4 in Stop
    // Every symbol is 11 modules wide and starts with a bar.
    expect(bc.bars[0]).toEqual([0, 2]); // Start C = 211232
    const last = bc.bars[bc.bars.length - 1]!;
    expect(last[0] + last[1]).toBe(123);
  });
  it("handles even digit counts and refuses non-digits", () => {
    expect(encodeDigits("12").values).toEqual([105, 12, (105 + 12) % 103, 106]);
    expect(() => encodeDigits("12a")).toThrow();
  });
});

describe("text metrics", () => {
  it("matches ReportLab: the example footer is 224.091 pt wide", () => {
    expect(textWidth("H", 7, FOOTER_SINGLE)).toBeCloseTo(224.091, 3);
  });
  it("knows which characters the card fonts can print", () => {
    expect(isWinAnsi("José Müller-Ørsted")).toBe(true);
    expect(isWinAnsi("Иван")).toBe(false);
    expect(pdfString("a(b)\\ ·")).toBe("a\\(b\\)\\\\ \\267");
  });
});

describe("EURion", () => {
  it("has 3 constellations of 5 rings, all inside the card", () => {
    const rings = eurionRings();
    expect(rings).toHaveLength(15);
    for (const [x, y] of rings) {
      expect(x - RING_OUTER_R).toBeGreaterThan(0);
      expect(y - RING_OUTER_R).toBeGreaterThan(0);
      expect(x + RING_OUTER_R).toBeLessThan(CARD_W);
      expect(y + RING_OUTER_R).toBeLessThan(CARD_H);
    }
  });
  it("is drawn only when asked", () => {
    const face = cardFace({ code: "5550100200300", full_name: "A", rank: "citizen", dob: "2010-01-01", registered: "2026-01-01", renewed: null }, ymd("2026-12-21"));
    const green = (ops: ReturnType<typeof cardOps>) => ops.filter((o) => o.t === "circle" && o.stroke === "#00ff00").length;
    expect(green(cardOps(face, { eurion: true, hasPhoto: false }))).toBe(15);
    expect(green(cardOps(face, { eurion: false, hasPhoto: false }))).toBe(0);
  });
});

// A minimal JPEG header: SOI, then a baseline frame header for 624 x 800, 3 components.
const FAKE_JPEG = fakeJpeg();

describe("PDF writer", () => {
  it("reads JPEG sizes", () => {
    expect(jpegInfo(FAKE_JPEG)).toEqual({ width: 624, height: 800, components: 3 });
  });
  it("writes a Letter page with a correct cross-reference table", async () => {
    const face = cardFace({ code: "5550100200300", full_name: "Test", rank: "founder", dob: "2012-03-08", registered: "2026-11-11", renewed: null }, ymd("2026-12-21"));
    for (const bytes of [await singleCardPdf({ face, photo: FAKE_JPEG }, { eurion: true }), await sheetPdf(Array(9).fill({ face, photo: null }), { eurion: false })]) {
      const text = new TextDecoder("latin1").decode(bytes);
      expect(text.startsWith("%PDF-1.4")).toBe(true);
      expect(text).toContain("/MediaBox [0 0 612 792]");
      const startxref = Number(/startxref\n(\d+)/.exec(text)![1]);
      expect(text.slice(startxref, startxref + 4)).toBe("xref");
      const offsets = [...text.slice(startxref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
      offsets.forEach((o, i) => expect(text.slice(o, o + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
    }
  });
  it("puts 8 cards on each sheet page", async () => {
    const face = cardFace({ code: "1234567890123", full_name: "T", rank: "citizen", dob: "2010-01-01", registered: "2026-01-01", renewed: null }, ymd("2026-12-21"));
    const text = new TextDecoder("latin1").decode(await sheetPdf(Array(17).fill({ face, photo: null }), { eurion: false }));
    expect(/\/Count (\d+)/.exec(text)![1]).toBe("3");
  });
});

describe("auth", () => {
  it("signs and checks tokens, refusing tampered or expired ones", async () => {
    const t = await signToken({ role: "member", id: "abc123", tag: "t1" }, "k1", Date.UTC(2026, 11, 21));
    expect(await verifyToken(t, "k1", Date.UTC(2026, 11, 21, 1))).toEqual({ role: "member", id: "abc123", tag: "t1" });
    expect(await verifyToken(t, "k2", Date.UTC(2026, 11, 21, 1))).toBeNull();
    expect(await verifyToken(t, "k1", Date.UTC(2026, 11, 23))).toBeNull();
    const [v, , sig] = t.split(".");
    const forged = btoa(JSON.stringify({ r: "a", v: 1, exp: 9e9 })).replace(/=+$/, "");
    expect(await verifyToken(`${v}.${forged}.${sig}`, "k1")).toBeNull();
  });
  it("hashes PINs with a salt and checks them", async () => {
    const a = await hashPin("sample-test-pin-0001");
    const b = await hashPin("sample-test-pin-0001");
    expect(a).not.toBe(b);
    expect(await checkPin("sample-test-pin-0001", a)).toBe(true);
    expect(await checkPin("sample-test-pin-0002", a)).toBe(false);
    expect(await checkPin("anything", "garbage")).toBe(false);
  });
});

describe("review fixes", () => {
  const today = ymd("2026-12-21");
  const nameOp = (full_name: string) => {
    const ops = cardOps(cardFace({ code: "5550100200300", full_name, rank: "citizen", dob: "2010-01-01", registered: "2026-01-01", renewed: null }, today), { eurion: false, hasPhoto: false });
    return ops.find((o) => o.t === "text" && o.font === "HB" && o.y === 111.24) as Extract<ReturnType<typeof cardOps>[number], { t: "text" }>;
  };

  it("shrinks a long name without cutting it when it fits at 7 pt or more", () => {
    for (const n of ["Alexander Christopher Worthington", "Alexander Maximilian Rodríguez-García", "Alexander Jacqueline Van der Merwe"]) {
      const op = nameOp(n);
      expect(op.text).toBe(n);
      expect(op.size).toBeLessThan(11.5);
      expect(textWidth("HB", op.size, op.text)).toBeLessThanOrEqual(230.76 - 68.3712);
    }
  });

  it("cuts only names too long even at 7 pt, and keeps them inside the card", () => {
    const op = nameOp("Maximiliana Alexandrina Featherstonehaugh-Worthington III");
    expect(op.size).toBe(7);
    expect(op.text.endsWith("\u2026")).toBe(true);
    expect(op.text).not.toMatch(/ \u2026$/);
    expect(textWidth("HB", op.size, op.text)).toBeLessThanOrEqual(230.76 - 68.3712);
  });

  it("normalises names: decomposed accents accepted, soft hyphens removed", () => {
    const r = validateFields({ code: "5550100200300", full_name: "Jose\u0301 Anna\u00adMaria", rank: "citizen", dob: "2010-01-01", registered: "2026-01-01" }, today);
    expect(r.ok && r.fields.full_name).toBe("José AnnaMaria");
  });

  it("reads JPEG headers strictly, up to the first scan", async () => {
    const { readJpegFrame, isPrintableFrame } = await import("../src/shared/jpeg");
    expect(readJpegFrame(FAKE_JPEG)).toEqual({ marker: 0xc0, precision: 8, width: 624, height: 800, components: 3, orientation: 0, tables: true });
    expect(isPrintableFrame(readJpegFrame(FAKE_JPEG))).toBe(true);
    expect(readJpegFrame(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9]))).toBeNull();
    expect(readJpegFrame(new Uint8Array([0xff, 0xd8, 0x00, 0x00]))).toBeNull();
    expect(readJpegFrame(fakeJpeg({ headerOnly: true }))).toBeNull(); // no scan
    expect(isPrintableFrame(readJpegFrame(fakeJpeg({ components: 4 })))).toBe(false);
    expect(isPrintableFrame(readJpegFrame(fakeJpeg({ noTables: true })))).toBe(false);
    expect(readJpegFrame(fakeJpeg({ exif: {} }))?.orientation).toBe(0);
    expect(readJpegFrame(fakeJpeg({ exif: { orientation: 6 } }))?.orientation).toBe(6);
    expect(readJpegFrame(fakeJpeg({ exif: { orientation: 3, littleEndian: true, afterFrame: true } }))?.orientation).toBe(3);
    expect(readJpegFrame(fakeJpeg({ exif: { orientation: 1, broken: true } }))?.orientation).toBe(-1);
    expect(isPrintableFrame(readJpegFrame(fakeJpeg({ exif: { orientation: 6 } })))).toBe(false);
    expect(isPrintableFrame(readJpegFrame(fakeJpeg({ exif: { orientation: 1 } })))).toBe(true);
  });

  it("drops Exif and XMP before upload, and keeps everything else byte for byte", async () => {
    const { readJpegFrame, stripJpegMetadata } = await import("../src/shared/jpeg");
    const withExif = fakeJpeg({ exif: { orientation: 1 } });
    const stripped = stripJpegMetadata(withExif);
    expect(Array.from(stripped)).toEqual(Array.from(FAKE_JPEG));
    expect(readJpegFrame(stripped)?.orientation).toBe(0);
    expect(stripJpegMetadata(FAKE_JPEG)).toBe(FAKE_JPEG); // nothing to drop: the same bytes back
    const junk = new Uint8Array([0xff, 0xd8, 0x12, 0x34]);
    expect(stripJpegMetadata(junk)).toBe(junk);
  });

  it("keys names for search: accents, case, spaces and hyphens folded", () => {
    expect(searchKey("Zoë Ångström-Lund")).toBe("zoeangstromlund");
    expect(searchKey("MARY\u2010JANE  o\u0301")).toBe("maryjaneo");
    expect(searchKey("İstanbul")).toBe("istanbul");
    expect(searchKey("5550 1002-00300")).toBe("5550100200300");
  });

  it("prints a sheet even when one photo can't be embedded, and names that card", async () => {
    const face = (code: string) => cardFace({ code, full_name: "T", rank: "citizen", dob: "2010-01-01", registered: "2026-01-01", renewed: null }, today);
    const broken = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9]);
    const bad: string[] = [];
    const bytes = await sheetPdf([{ face: face("1111111111111"), photo: FAKE_JPEG }, { face: face("2222222222222"), photo: broken }], { eurion: false, onBadPhoto: (c) => bad.push(c) });
    expect(bad).toEqual(["2222222222222"]);
    expect(new TextDecoder("latin1").decode(bytes)).toContain("/Subtype /Image");
  });
});
