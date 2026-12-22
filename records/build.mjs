// Puts the modules to deploy in dist/: fills in the hashes of the page's inline scripts (its content
// security policy allows only those) and a build id that changes with every release.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const src = new URL("src/", import.meta.url), out = new URL("dist/", import.meta.url);
const files = Object.fromEntries(readdirSync(src).sort().map((f) => [f, readFileSync(new URL(f, src), "utf8")]));
if (files["a4.js"] !== files["a4.txt"]) throw new Error("a4.js (the server's copy) and a4.txt (the page's) must be the same file.");
const scripts = [...files["index.html"].matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`);
const build = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 12);
files["worker.js"] = files["worker.js"].replace("__SCRIPT_HASHES__", () => scripts.join(" ")).replace("__BUILD__", build);
mkdirSync(out, { recursive: true });
for (const [f, s] of Object.entries(files)) writeFileSync(new URL(f, out), s);
console.log(`built dist/ (${build})`);
