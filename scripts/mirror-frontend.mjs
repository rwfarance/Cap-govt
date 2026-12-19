#!/usr/bin/env node
// Mirrors the compiled Base44 frontend into public/ so the Worker can serve it unchanged.
//
//   node scripts/mirror-frontend.mjs [--origin https://cap-govt.base44.app]
//
// It downloads the entry chunks named in the live index.html, follows every
// chunk those chunks import, then applies the string patches in
// scripts/patches.json. It never runs the downloaded code.
// public/index.html is hand-maintained (Base44's injected trackers removed) and
// is only rewritten to point at the current entry chunk names.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = join(root, "public");
const args = process.argv.slice(2);
const origin = (args[args.indexOf("--origin") + 1] && args.includes("--origin")
  ? args[args.indexOf("--origin") + 1]
  : "https://cap-govt.base44.app").replace(/\/$/, "");

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res;
}

// Chunk references Vite emits: "assets/x.js" in __vite__mapDeps, and "./x.js" in dynamic imports.
function referencedAssets(code, fromPath) {
  const found = new Set();
  for (const m of code.matchAll(/["'`](assets\/[A-Za-z0-9._-]+\.(?:js|css|woff2?|png|svg|jpe?g|webp))["'`]/g)) {
    found.add(m[1]);
  }
  for (const m of code.matchAll(/["'`]\.\/([A-Za-z0-9._-]+\.(?:js|css))["'`]/g)) {
    found.add(posix.join(posix.dirname(fromPath), m[1]));
  }
  return found;
}

const html = await (await get(`${origin}/`)).text();
const entries = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)].map((m) => m[1]);
if (!entries.length) throw new Error("No /assets/ entries found in index.html");

const queue = [...entries];
const done = new Map(); // path -> text content (js/css) or Buffer
while (queue.length) {
  const path = queue.shift();
  if (done.has(path)) continue;
  const res = await get(`${origin}/${path}`);
  const isText = /\.(js|css)$/.test(path);
  const body = isText ? await res.text() : Buffer.from(await res.arrayBuffer());
  done.set(path, body);
  if (isText) for (const ref of referencedAssets(body, path)) if (!done.has(ref)) queue.push(ref);
}

const patches = JSON.parse(await readFile(join(root, "scripts", "patches.json"), "utf8"));
const applied = [];
for (const [path, body] of done) {
  let out = body;
  if (typeof out === "string") {
    for (const p of patches) {
      if (p.file && !new RegExp(p.file).test(path)) continue;
      const count = out.split(p.find).length - 1;
      if (count === 0) continue;
      if (p.expectCount != null && count !== p.expectCount) {
        throw new Error(`Patch "${p.name}" matched ${count}x in ${path}, expected ${p.expectCount}`);
      }
      out = out.split(p.find).join(p.replace);
      applied.push(`${p.name} (${count}x in ${path})`);
    }
  }
  const dest = join(publicDir, path);
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, out);
}

const missing = patches.filter((p) => p.required && !applied.some((a) => a.startsWith(`${p.name} `)));
if (missing.length) throw new Error(`Required patches did not apply: ${missing.map((p) => p.name).join(", ")}`);

// Keep public/index.html in step with the current entry chunk names.
const indexPath = join(publicDir, "index.html");
let index = await readFile(indexPath, "utf8");
const js = entries.find((e) => /index-[^/]+\.js$/.test(e));
const css = entries.find((e) => /index-[^/]+\.css$/.test(e));
index = index.replace(/\/assets\/index-[^"]+\.js/, `/${js}`).replace(/\/assets\/index-[^"]+\.css/, `/${css}`);
await writeFile(indexPath, index);

console.log(`Mirrored ${done.size} files from ${origin}:`);
for (const p of done.keys()) console.log(`  public/${p}`);
console.log(applied.length ? `Patches applied:\n  ${applied.join("\n  ")}` : "No patches applied.");
