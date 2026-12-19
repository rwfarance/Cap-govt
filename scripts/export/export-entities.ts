// Exports every table of the Base44 app to NDJSON, one file per entity.
// Run it on YOUR computer, from this repo's folder, signed in as the app owner:
//
//   npx base44 login
//   cat scripts/export/export-entities.ts | BASE44_EXEC_SDK_VERSION=0.8.67 \
//     npx base44 exec --app-id 6ac421a97b16077abb520671 --privileged --data-env prod
//
// `base44 exec` runs this with Deno and a signed-in SDK client as the global `base44`.
// --privileged reads every row (it bypasses the app's access rules; owner/editor only).
// Output: exports/<timestamp>/<Entity>.ndjson, files.ndjson (every file reference
// found) and manifest.json (counts). exports/ is git-ignored: it holds personal data.
//
// Reads only. It never writes to Base44. Re-run it any time (for the final sync too).

declare const base44: any;
declare const Deno: any;

const ENTITIES = [
  "User", "Member", "LedgerEntry", "BalanceRequest", "Institution", "InstitutionEntry",
  "Document", "TrustedSite", "Promotion", "ChatArea", "ChatMessage",
];
const PAGE = 1000;
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = `${Deno.env.get("EXPORT_DIR") ?? "exports"}/${stamp}`;
await Deno.mkdir(outDir, { recursive: true });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Base44 rate-limits per workspace; back off on 429 instead of failing the run.
async function withRetry<T>(what: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e: any) {
      const status = e?.status ?? e?.response?.status;
      if (status === 429 && attempt <= 8) {
        const wait = Math.min(60_000, 2_000 * attempt);
        console.error(`  ${what}: rate limited, waiting ${wait / 1000}s`);
        await sleep(wait);
        continue;
      }
      throw new Error(`${what} failed (status ${status ?? "?"}): ${e?.message ?? e}`);
    }
  }
}

// File references are plain strings inside records: public URLs on Base44 storage,
// and private "file_uri" values that need a signed URL to download.
const FILE_URL = /^https?:\/\/[^/]*(base44\.(app|com)|supabase\.co)\//i;
function findFiles(entity: string, rec: any, out: any[]) {
  const walk = (v: any, path: string) => {
    if (typeof v === "string") {
      if (FILE_URL.test(v)) out.push({ entity, id: rec.id, field: path, kind: "public", value: v });
      else if (/^(mp\/)?private\//.test(v) || /(^|_)file_uri$/.test(path)) out.push({ entity, id: rec.id, field: path, kind: "private", value: v });
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
  };
  walk(rec, "");
}

const manifest: any = { app_id: "6ac421a97b16077abb520671", exported_at: new Date().toISOString(), entities: {} };
const files: any[] = [];

for (const entity of ENTITIES) {
  const api = base44.entities[entity];
  let expected: number | null = null;
  try {
    expected = await withRetry(`${entity} count`, () => api.count({}));
  } catch (e) {
    console.error(`  ${entity}: count unavailable (${(e as Error).message})`);
  }
  const lines: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await withRetry(`${entity} page`, () =>
      api.list({ limit: PAGE, sort: "created_date", ...(cursor ? { cursor } : {}) }),
    );
    for (const rec of page.items ?? []) {
      lines.push(JSON.stringify(rec));
      findFiles(entity, rec, files);
    }
    cursor = page.has_more ? page.next_cursor : undefined;
  } while (cursor);
  await Deno.writeTextFile(`${outDir}/${entity}.ndjson`, lines.join("\n") + (lines.length ? "\n" : ""));
  manifest.entities[entity] = { exported: lines.length, count: expected };
  const flag = expected != null && expected !== lines.length ? "  <-- MISMATCH" : "";
  console.log(`${entity.padEnd(18)} ${String(lines.length).padStart(7)} rows (count says ${expected ?? "?"})${flag}`);
}

await Deno.writeTextFile(`${outDir}/files.ndjson`, files.map((f) => JSON.stringify(f)).join("\n") + "\n");
manifest.files = {
  public: files.filter((f) => f.kind === "public").length,
  private: files.filter((f) => f.kind === "private").length,
};
await Deno.writeTextFile(`${outDir}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(`\nFile references: ${manifest.files.public} public, ${manifest.files.private} private`);
console.log(`Done: ${outDir}`);
