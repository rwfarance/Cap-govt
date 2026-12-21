// Prints the SQL that stores a master PIN as a salted PBKDF2 hash (table meta).
// The PIN is read from standard input so it never appears in a command line or a file:
//   printf '%s' 'your-pin-here' | node scripts/pin-hash.mjs
// Run the printed SQL against the cap-cards D1 database. It also bumps pin_ver, which signs out
// any master sessions that used the old PIN.
import { hashPin, PIN_MIN_LENGTH } from "../src/auth.ts";

const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const pin = Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
if (pin.length < PIN_MIN_LENGTH) {
  console.error(`The PIN needs at least ${PIN_MIN_LENGTH} characters.`);
  process.exit(1);
}
const hash = await hashPin(pin);
console.log(
  `INSERT INTO meta (k, v) VALUES ('pin', '${hash}') ON CONFLICT (k) DO UPDATE SET v = excluded.v;\n` +
    `INSERT INTO meta (k, v) VALUES ('pin_ver', '1') ON CONFLICT (k) DO UPDATE SET v = CAST(CAST(v AS INTEGER) + 1 AS TEXT);`,
);
