// Calendar dates as plain 'YYYY-MM-DD' strings: no time zones, no Date parsing surprises.

export interface Ymd {
  y: number;
  m: number; // 1-12
  d: number; // 1-31
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function daysInMonth(y: number, m: number): number {
  return [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
}

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** Parses 'YYYY-MM-DD'; returns null unless it is a real calendar date. */
export function parseYmd(s: unknown): Ymd | null {
  if (typeof s !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  return { y, m: mo, d };
}

export function toIso(v: Ymd): string {
  return `${String(v.y).padStart(4, "0")}-${String(v.m).padStart(2, "0")}-${String(v.d).padStart(2, "0")}`;
}

/** Adds months, keeping the day but clamping to the month's last day (Aug 31 + 6 → Feb 28/29). */
export function addMonths(v: Ymd, months: number): Ymd {
  const total = v.y * 12 + (v.m - 1) + months;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return { y, m, d: Math.min(v.d, daysInMonth(y, m)) };
}

/** 'Mar 8, 2012' (the app's `MMM d, yyyy`). */
export function formatYmd(v: Ymd): string {
  return `${MONTHS[v.m - 1]} ${v.d}, ${v.y}`;
}

export function compareYmd(a: Ymd, b: Ymd): number {
  return a.y - b.y || a.m - b.m || a.d - b.d;
}

/** Whole years from `dob` to `today`. */
export function ageOn(dob: Ymd, today: Ymd): number {
  let age = today.y - dob.y;
  if (today.m < dob.m || (today.m === dob.m && today.d < dob.d)) age -= 1;
  return age;
}

/** The card expires 6 months after its last renewal, or after registration if never renewed. */
export const TERM_MONTHS = 6;

export function expiresOn(registered: Ymd, renewed: Ymd | null): Ymd {
  return addMonths(renewed ?? registered, TERM_MONTHS);
}

/** Today's date in the local time zone of whoever runs this (the browser shows the viewer's day). */
export function localToday(now: Date = new Date()): Ymd {
  return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
}

/** Today's date in UTC (used by the Worker). */
export function utcToday(now: Date = new Date()): Ymd {
  return { y: now.getUTCFullYear(), m: now.getUTCMonth() + 1, d: now.getUTCDate() };
}
