// Calls to the Worker's JSON API. The sign-in token lives in sessionStorage, so closing the tab signs out.

import type { CardFields, CardRecord, CardStatus, FieldErrors } from "../src/shared/card";

const TOKEN_KEY = "cap-cards-token";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fields: FieldErrors = {},
    /** Approving a card whose email isn't confirmed yet. */
    readonly unconfirmed = false,
  ) {
    super(message);
  }
}

export function getToken(): string | null {
  try {
    return sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null): void {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode: the token just isn't kept */
  }
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    // Relative, because the Bureau of Information shows this page under /cards/.
    res = await fetch(path.slice(1), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "Can't reach the card office. Check your connection and try again.");
  }
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    /* empty or non-JSON body */
  }
  if (!res.ok) {
    throw new ApiError(res.status, typeof data.error === "string" ? data.error : "Something went wrong.", (data.fields as FieldErrors) ?? {}, data.unconfirmed === true);
  }
  return data as T;
}

export interface CardList {
  cards: CardRecord[];
  matched: number;
  truncated: boolean;
  /** Approved cards per rank. */
  rank_counts: Record<string, number>;
  status_counts: Record<CardStatus, number>;
}

export type LoginResult = { needPin: true } | { needCode: true; sent: boolean } | { needNewPin: true } | { role: "master"; token: string } | { role: "member"; token: string; card: CardRecord };

export const api = {
  login: (code: string, pin?: string) => call<LoginResult>("POST", "/api/login", pin ? { code, pin } : { code }),
  /** Signs in to a card that has no PIN yet, choosing one. */
  loginNewPin: (code: string, newPin: string) => call<LoginResult>("POST", "/api/login", { code, newPin }),
  /** With the code emailed to a new member, or asking for another email. */
  verify: (code: string, pin: string, emailCode: string) => call<LoginResult>("POST", "/api/login", { code, pin, emailCode }),
  sendCode: (code: string, pin: string) => call<LoginResult>("POST", "/api/login", { code, pin, sendCode: true }),
  sso: (pass: string, verifier: string) => call<{ role: "member"; token: string; card: CardRecord }>("POST", "/api/sso", { pass, verifier }),
  logout: () => call<{ ok: true }>("POST", "/api/logout", {}),
  me: () => call<{ role: "master" } | { role: "member"; card: CardRecord }>("GET", "/api/me"),
  myPhoto: () => call<{ photo: string | null }>("GET", "/api/me/photo"),
  create: (fields: CardFields, photo: string | null, pin: string, email: string) =>
    call<{ needCode: true; card: CardRecord }>("POST", "/api/cards", { ...fields, photo, pin, email }),
  photoLink: (token: string) => call<{ role: "member"; token: string; card: CardRecord }>("POST", "/api/photo-link", { token }),
  setMyPhoto: (photo: string) => call<{ card: CardRecord }>("POST", "/api/me/photo", { photo }),
  changeMyPin: (current: string, next: string) => call<{ token: string }>("POST", "/api/me/pin", { current, next }),
  resetPin: (code: string) => call<{ reset: string }>("POST", "/api/admin/reset-pin", { code }),
  allCards: (q = "", rank = "", status = "") => call<CardList>("POST", "/api/admin/cards", { q, rank, status }),
  review: (code: string, decision: "approve" | "reject", anyway = false) => call<{ card: CardRecord }>("POST", "/api/admin/review", { code, decision, anyway }),
  lookup: (codes: string[]) => call<{ cards: CardRecord[] }>("POST", "/api/admin/lookup", { codes }),
  photoOf: (code: string) => call<{ photo: string | null }>("POST", "/api/admin/photo", { code }),
  save: (originalCode: string | null, fields: CardFields, photo: string | null | undefined, email?: string) =>
    call<{ card: CardRecord; emailed?: boolean }>("POST", "/api/admin/save", { ...fields, original_code: originalCode, photo, email }),
  remove: (code: string) => call<{ deleted: string }>("POST", "/api/admin/delete", { code }),
  changePin: (current: string, next: string) => call<{ token: string }>("POST", "/api/admin/pin", { current, next }),
};
