// Puts the modules to deploy in dist/. The script and styles are served under a name that contains
// their hash, so browsers can cache them for good. The page draws member cards with the code of CAP
// Cards (../cards), so both sites show the same card.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const src = (f) => readFileSync(new URL(`src/${f}`, import.meta.url), "utf8");
const app = await build({
  entryPoints: [fileURLToPath(new URL("src/app.js", import.meta.url))],
  bundle: true,
  format: "esm",
  target: "es2022",
  charset: "utf8",
  write: false,
});
const files = { html: src("index.html"), js: app.outputFiles[0].text, css: src("app.css"), favicon: src("favicon.svg") };
const hash = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 12);
const out = new URL("dist/", import.meta.url);
mkdirSync(out, { recursive: true });
const put = (f, s) => writeFileSync(new URL(f, out), s);
put("smtp.js", src("smtp.js"));
put("worker.js", src("worker.js").replaceAll("__ASSET_HASH__", hash));
put("index.html", files.html.replaceAll("__ASSET_HASH__", hash));
put("app.js.txt", files.js);
put("app.css.txt", files.css);
put("favicon.svg.txt", files.favicon);
console.log(`built dist/ (${hash})`);
