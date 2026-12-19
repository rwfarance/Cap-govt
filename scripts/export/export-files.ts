// Downloads every file referenced in an export (photos, documents) into <export>/files/.
// Run on YOUR computer after export-entities.ts:
//
//   cat scripts/export/export-files.ts | EXPORT_PATH=exports/<timestamp> MAX_PRIVATE=50 \
//     BASE44_EXEC_SDK_VERSION=0.8.67 npx base44 exec --app-id 6ac421a97b16077abb520671 --privileged --data-env prod
//
// Public files download directly and cost nothing. Each PRIVATE file needs one
// CreateFileSignedUrl call, which uses a Base44 integration credit. MAX_PRIVATE
// caps how many are spent per run (default 0 = public files only). The run is
// resumable: files already downloaded are skipped, and it stops cleanly when
// Base44 answers 402 (credits used up). Writes <export>/files/index.ndjson.

declare const base44: any;
declare const Deno: any;

const exportPath = Deno.env.get("EXPORT_PATH");
if (!exportPath) throw new Error("Set EXPORT_PATH to the export folder, e.g. exports/2026-12-20T10-00-00-000Z");
const maxPrivate = Number(Deno.env.get("MAX_PRIVATE") ?? "0");
const filesDir = `${exportPath}/files`;
await Deno.mkdir(filesDir, { recursive: true });

const refs = (await Deno.readTextFile(`${exportPath}/files.ndjson`)).split("\n").filter(Boolean).map((l: string) => JSON.parse(l));
const unique = new Map<string, any>();
for (const r of refs) if (!unique.has(r.value)) unique.set(r.value, r);

async function sha(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
async function exists(p: string) {
  try { await Deno.stat(p); return true; } catch { return false; }
}

const index: any[] = [];
let spent = 0, downloaded = 0, skipped = 0, failed = 0;
for (const [value, ref] of unique) {
  const name = (value.split("?")[0].split("/").pop() || "file").replace(/[^\w.-]/g, "_").slice(-80);
  const local = `${filesDir}/${await sha(value)}-${name}`;
  if (await exists(local)) { skipped++; index.push({ value, kind: ref.kind, local }); continue; }
  try {
    let url = value;
    if (ref.kind === "private") {
      if (spent >= maxPrivate) continue;
      spent++;
      const r = await base44.integrations.Core.CreateFileSignedUrl({ file_uri: value, expires_in: 600 });
      url = r.signed_url;
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await Deno.writeFile(local, new Uint8Array(await res.arrayBuffer()));
    index.push({ value, kind: ref.kind, local, content_type: res.headers.get("content-type") });
    downloaded++;
  } catch (e: any) {
    const status = e?.status ?? e?.response?.status;
    if (status === 402) { console.error("Base44 integration credits are used up: stopping. Re-run after they reset."); break; }
    failed++;
    console.error(`  failed: ${ref.entity}.${ref.field} (${ref.kind}): ${e?.message ?? e}`);
  }
}
await Deno.writeTextFile(`${filesDir}/index.ndjson`, index.map((x) => JSON.stringify(x)).join("\n") + "\n");
const privateLeft = [...unique.values()].filter((r) => r.kind === "private").length - index.filter((x) => x.kind === "private").length;
console.log(`Downloaded ${downloaded}, already had ${skipped}, failed ${failed}, credits spent ${spent}. Private files still to fetch: ${privateLeft}.`);
