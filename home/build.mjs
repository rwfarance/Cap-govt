// Puts the modules to deploy in dist/. The script and styles are served under a name that contains
// their hash, so browsers can cache them for good.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const src = (f) => readFileSync(new URL(`src/${f}`, import.meta.url), "utf8");
const files = { html: src("index.html"), js: src("app.js"), css: src("app.css"), favicon: src("favicon.svg") };
const hash = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 12);
const out = new URL("dist/", import.meta.url);
mkdirSync(out, { recursive: true });
const put = (f, s) => writeFileSync(new URL(f, out), s);
put("worker.js", src("worker.js").replaceAll("__ASSET_HASH__", hash));
put("index.html", files.html.replaceAll("__ASSET_HASH__", hash));
put("app.js.txt", files.js);
put("app.css.txt", files.css);
put("favicon.svg.txt", files.favicon);
console.log(`built dist/ (${hash})`);
