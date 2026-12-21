// The same hash as cards/src/auth.ts, for seeding the master PIN.
import { pbkdf2Sync, randomBytes } from "node:crypto";
export function hashPin(pin) {
  const salt = randomBytes(16);
  return `pbkdf2-sha256$5000$${salt.toString("base64url")}$${pbkdf2Sync(pin, salt, 5000, 32, "sha256").toString("base64url")}`;
}
