// Code 128 barcode encoder. Member numbers are all digits, so the encoding is
// Start C, one symbol per pair of digits and, for an odd count, Code B and the last digit
// (13 digits: Start C, 6 pairs, Code B, 1 digit, checksum, Stop). This is the same symbol
// sequence as the example print sheet, so any Code 128 scanner reads back the member number.
//
// Each pattern lists bar, space, bar, space, bar, space widths in modules (the Stop pattern
// has a 7th, final bar). Table taken from ReportLab's code128.py and checked by decoding
// generated barcodes with zxing-cpp (see test/barcode.test.ts and e2e/check_pdf.py).

const PATTERNS: readonly string[] = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213','221312','231212',
  '112232','122132','122231','113222','123122','123221','223211','221132','221231','213212','223112','312131',
  '311222','321122','321221','312212','322112','322211','212123','212321','232121','111323','131123','131321',
  '112313','132113','132311','211313','231113','231311','112133','112331','132131','113123','113321','133121',
  '313121','211331','231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214','112412','122114',
  '122411','142112','142211','241211','221114','413111','241112','134111','111242','121142','121241','114212',
  '124112','124211','411212','421112','421211','212141','214121','412121','111143','111341','131141','114113',
  '114311','411113','411311','113141','114131','311141','411131','211412','211214','211232','2331112',];

const START_C = 105;
const CODE_B = 100;
const STOP = 106;

/** Quiet zone required on each side, in modules (ISO/IEC 15417: at least 10). */
export const QUIET_MODULES = 10;

export interface Barcode {
  /** Symbol values, start to stop. */
  values: number[];
  /** Bar runs as [startModule, widthModules], left to right, starting at module 0 (no quiet zone). */
  bars: Array<[number, number]>;
  /** Total width in modules, without quiet zones. */
  modules: number;
}

/** Encodes a string of digits (at least one) as Code 128. */
export function encodeDigits(digits: string): Barcode {
  if (!/^\d+$/.test(digits)) throw new Error("Code 128: digits only");
  const values: number[] = [START_C];
  let i = 0;
  for (; i + 1 < digits.length; i += 2) values.push(Number(digits.slice(i, i + 2)));
  if (i < digits.length) {
    values.push(CODE_B);
    values.push(digits.charCodeAt(i) - 32); // Code B value of '0'..'9' is 16..25
  }
  let sum = values[0]!;
  for (let k = 1; k < values.length; k++) sum += values[k]! * k;
  values.push(sum % 103);
  values.push(STOP);

  const bars: Array<[number, number]> = [];
  let x = 0;
  for (const v of values) {
    const p = PATTERNS[v]!;
    for (let k = 0; k < p.length; k++) {
      const w = p.charCodeAt(k) - 48;
      if (k % 2 === 0) bars.push([x, w]);
      x += w;
    }
  }
  return { values, bars, modules: x };
}
