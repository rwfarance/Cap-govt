// A member card's fields, their rules, and the values printed on the card.

import { ageOn, compareYmd, expiresOn, formatYmd, parseYmd, type Ymd } from "./dates";
import { readJpegFrame, isPrintableFrame } from "./jpeg";
import { isWinAnsi } from "./metrics";
import { RANK_KEYS, rankOf, type Rank } from "./ranks";

export interface CardFields {
  code: string; // 13 digits
  full_name: string;
  rank: string; // a key of RANKS
  dob: string; // YYYY-MM-DD
  registered: string; // YYYY-MM-DD, printed as ISSUED
  renewed: string | null; // YYYY-MM-DD or null
}

/** pending: made on the public page, waiting for the master; approved: valid; rejected: not approved. */
export type CardStatus = "pending" | "approved" | "rejected";
export const CARD_STATUSES: readonly CardStatus[] = ["pending", "approved", "rejected"];

export interface CardRecord extends CardFields {
  status: CardStatus;
  has_photo: boolean;
  created: number;
  updated: number;
}

export const CODE_RE = /^\d{13}$/;
export const NAME_MAX = 60;
/**
 * The page makes 624 x 800 JPEGs of about 60-200 KB (it lowers the quality until one fits). With
 * the Worker's daily storage budget for public cards, this keeps the Free D1 database from filling.
 */
export const PHOTO_MAX_BYTES = 250_000;
/** The photo frame on the card is 46.0512 x 59.04 pt; uploads are cropped to this ratio. */
export const PHOTO_ASPECT = 46.0512 / 59.04;
export const PHOTO_PX = { w: 624, h: 800 } as const;

export type FieldErrors = Partial<Record<keyof CardFields | "photo" | "pin" | "email" | "emailCode", string>>;

/** Same rule as Home (home/src/worker.js), which sends the emails. */
export function isEmail(v: string): boolean {
  return v.length <= 254 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(v);
}

/**
 * Normalises a name for printing: Unicode NFC (so a decomposed "e + accent" becomes "é", which the
 * card fonts can print), no soft hyphens (invisible on screen, a visible hyphen in the PDF),
 * runs of spaces collapsed, ends trimmed.
 */
export function cleanName(name: string): string {
  return name.normalize("NFC").replace(/\u00ad/g, "").replace(/\s+/g, " ").trim();
}

/**
 * The form names (and searches) are compared in: accents dropped, lower case, no spaces, hyphens or
 * dashes, so "Mary-Jane", "mary jane" and "MÁRY JANE" all match. Computed here, not in SQL, because
 * SQLite's lower() and LIKE only fold ASCII letters.
 */
export function searchKey(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\s\u00ad\u2010-\u2015-]/g, "");
}

/** The search key stored with a card: "-" when the name has nothing searchable ("" means "not keyed yet"). */
export function nameKey(name: string): string {
  return searchKey(name) || "-";
}

/**
 * Checks and normalises card fields. `today` bounds the date of birth.
 * Returns the cleaned fields, or the error message for each bad field.
 */
export function validateFields(
  input: Record<string, unknown>,
  today: Ymd,
): { ok: true; fields: CardFields } | { ok: false; errors: FieldErrors } {
  const errors: FieldErrors = {};
  const code = typeof input.code === "string" ? input.code.trim() : "";
  if (!CODE_RE.test(code)) errors.code = "Enter exactly 13 digits.";

  const full_name = typeof input.full_name === "string" ? cleanName(input.full_name) : "";
  if (!full_name) errors.full_name = "Enter the name to print on the card.";
  else if (full_name.length > NAME_MAX) errors.full_name = `Keep the name to ${NAME_MAX} characters.`;
  else if (!isWinAnsi(full_name)) errors.full_name = "Use Latin letters (accents are fine); emoji and other scripts can't be printed.";

  const rank = typeof input.rank === "string" ? input.rank : "";
  if (!RANK_KEYS.includes(rank)) errors.rank = "Choose a rank.";

  const dob = parseYmd(input.dob);
  if (!dob) errors.dob = "Enter a date of birth.";
  else if (dob.y < 1900) errors.dob = "Enter a date after 1900.";
  else if (compareYmd(dob, addDay(today)) > 0) errors.dob = "The date of birth can't be in the future.";

  const registered = parseYmd(input.registered);
  if (!registered) errors.registered = "Enter the registration date.";
  else if (registered.y < 1900 || registered.y > 2100) errors.registered = "Enter a date between 1900 and 2100.";
  else if (dob && compareYmd(registered, dob) < 0) errors.registered = "Registration can't be before the date of birth.";

  let renewed: Ymd | null = null;
  if (input.renewed !== undefined && input.renewed !== null && input.renewed !== "") {
    renewed = parseYmd(input.renewed);
    if (!renewed) errors.renewed = "Enter a valid renewal date or leave it empty.";
    else if (renewed.y > 2100) errors.renewed = "Enter a date before 2100.";
    else if (registered && compareYmd(renewed, registered) < 0) errors.renewed = "Renewal can't be before registration.";
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    fields: {
      code,
      full_name,
      rank,
      dob: input.dob as string,
      registered: input.registered as string,
      renewed: renewed ? (input.renewed as string) : null,
    },
  };
}

// The Worker checks dates in UTC; a browser east of UTC can be a day ahead.
function addDay(v: Ymd): Ymd {
  const t = new Date(Date.UTC(v.y, v.m - 1, v.d + 1));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** The text printed on the card, worked out for `today`. */
export interface CardFace {
  code: string;
  name: string;
  rank: Rank;
  dob: string;
  age: string;
  issued: string;
  expires: string;
}

export function cardFace(f: CardFields, today: Ymd): CardFace {
  const dob = parseYmd(f.dob);
  const registered = parseYmd(f.registered);
  const renewed = parseYmd(f.renewed);
  const age = dob ? ageOn(dob, today) : NaN;
  return {
    code: f.code,
    name: f.full_name,
    rank: rankOf(f.rank),
    dob: dob ? formatYmd(dob) : "",
    age: Number.isFinite(age) && age >= 0 ? `${age} ${age === 1 ? "year" : "years"}` : "",
    issued: registered ? formatYmd(registered) : "",
    expires: registered ? formatYmd(expiresOn(registered, renewed)) : "",
  };
}

/**
 * Checks the start of an uploaded photo, up to its first scan (a few KB): it must be the kind of
 * JPEG the page makes, 624 x 800, 8-bit, greyscale or RGB, baseline or progressive, with its tables,
 * and with no Exif rotation (browsers apply it, PDF readers don't, so screen and print would differ).
 * Exif without a rotation, such as Safari adds, is fine. Returns an error message, or null.
 */
export function photoHeadProblem(head: Uint8Array): string | null {
  const frame = readJpegFrame(head);
  if (frame && frame.orientation > 1) return "The photo carries a rotation the printer would ignore. Choose the picture again on this page.";
  if (!isPrintableFrame(frame)) return "The photo must be a JPEG made by this page.";
  if (frame.width !== PHOTO_PX.w || frame.height !== PHOTO_PX.h) return `The photo must be ${PHOTO_PX.w} x ${PHOTO_PX.h} pixels.`;
  return null;
}
