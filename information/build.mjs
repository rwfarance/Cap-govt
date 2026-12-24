// Puts the modules to deploy in dist/. The script and styles are served under a name that contains their hash, so
// browsers can cache them for good. Also makes dist/preview.html: the whole site in one file, with a pretend server
// and sample content, to look at before anything is live.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const src = (f) => readFileSync(new URL(`src/${f}`, import.meta.url), "utf8");
const [html, js, css, favicon] = ["index.html", "app.js", "app.css", "favicon.svg"].map(src);
const hash = createHash("sha256").update(JSON.stringify([html, js, css, favicon])).digest("hex").slice(0, 12);
const out = new URL("dist/", import.meta.url);
mkdirSync(out, { recursive: true });
const put = (f, s) => writeFileSync(new URL(f, out), s);
put("seal.js", src("seal.js"));
put("worker.js", src("worker.js").replaceAll("__ASSET_HASH__", hash));
put("index.html", html.replaceAll("__ASSET_HASH__", hash));
put("app.js.txt", js);
put("app.css.txt", css);
put("favicon.svg.txt", favicon);

const swap = (s, from, to) => {
  if (!s.includes(from)) throw new Error(`The preview needs ${from} in index.html.`);
  return s.replace(from, () => to);
};
const describe = '<meta name="claude:search" content="A clickable preview of the Bureau of Information website: government news, a calendar of meetings, votes and deadlines, member messages with shared documents, and newsletters. Navy, gold and cream. Sample content; nothing is sent.">';
let page = swap(html, "</title>", `</title>\n${describe}`);
page = swap(page, '<link rel="stylesheet" href="/app.__ASSET_HASH__.css">', `<style>${css}</style>`);
page = swap(page, '<script type="module" src="/app.__ASSET_HASH__.js"></script>', "");
page = swap(page, '<link rel="icon" href="/favicon.svg" type="image/svg+xml">', "");
page = swap(page, "</body>", `<script type="module">${src("preview.js")}\n${js}</script>\n</body>`);
put("preview.html", page);
console.log(`built dist/ (${hash})`);
