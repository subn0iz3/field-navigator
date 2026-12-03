// Check directory browse paging against a live controller, and report what
// /directory/listback (no parameters) returns afterwards. Read-only.
//
//   npx tsx src/cli/listverify.ts [--host 192.0.2.10] [--uri ROOM_LIST] [--limit 5]

import { fileURLToPath } from "node:url";
import { readFileSync, existsSync } from "node:fs";
import { CerebellumClient, type StoredPairing } from "../client/cerebellumClient";
import { nodeHttpTransport } from "../transport/nodeHttp";
import { parseListContent } from "../gui/listModel";

const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const host = flag("host") ?? process.env.FIELDNAV_HOST ?? "";
if (!host) {
  console.error("no controller: pass --host <ip> or set FIELDNAV_HOST");
  process.exit(1);
}
const uri = flag("uri") ?? "ROOM_LIST";
const limit = Number(flag("limit") ?? "5");

const PAIRING_FILE = fileURLToPath(new URL("../../capture/pairing.json", import.meta.url));
if (!existsSync(PAIRING_FILE)) {
  console.error("No capture/pairing.json — run `npx tsx src/cli/bringup.ts` first.");
  process.exit(1);
}

const stored: StoredPairing = JSON.parse(readFileSync(PAIRING_FILE, "utf8"));
const http = nodeHttpTransport({ host });
const client = new CerebellumClient({
  host, ip: stored.ip, http, paired: CerebellumClient.restore(stored),
});

const label = (row: { children: { tag: string; attrs: Record<string, string> }[] }) =>
  row.children.find((c) => c.tag === "textView")?.attrs.text ?? "(no label)";

async function main() {
  console.log(`\nbrowse ${uri} on ${host} (limit ${limit})`);
  const first = parseListContent(await client.directoryBrowse({ browseUri: uri, offset: 0, limit }));
  console.log(`  listLength=${first.listLength} listOffset=${first.listOffset} rows=${first.rows.length}`);
  for (const r of first.rows) {
    console.log(`  - [${r.tag}] ${label(r)}${r.events.length ? `  -> ${r.events[0].callback}` : ""}`);
  }

  const expected = Math.min(limit, first.listLength);
  if (first.rows.length !== expected) {
    console.log(`  ! expected ${expected} rows for limit=${limit}, got ${first.rows.length}`);
  }

  if (first.listLength <= limit) {
    console.log("\ndirectory fits in one page; skipping paging and listback checks\n");
    return;
  }

  console.log(`\npage 2 (offset ${limit})`);
  const second = parseListContent(await client.directoryBrowse({ browseUri: uri, offset: limit, limit }));
  console.log(`  listOffset=${second.listOffset} rows=${second.rows.length}`);
  for (const r of second.rows) console.log(`  - ${label(r)}`);

  // Rooms come back with id="", so compare on the label instead.
  const firstLabels = new Set(first.rows.map(label));
  const overlap = second.rows.map(label).filter((l) => firstLabels.has(l));
  console.log(overlap.length
    ? `  ! ${overlap.length} row(s) repeat from page 1: ${overlap.join(", ")}`
    : "  no overlap with page 1");

  console.log("\nlistback (undocumented; characterising)");
  try {
    const back = parseListContent(await client.directoryListback());
    console.log(`  listOffset=${back.listOffset} listLength=${back.listLength} rows=${back.rows.length}`);
    console.log(back.listOffset === 0
      ? "  -> returns the first window (cursor rewind)"
      : `  -> returns offset ${back.listOffset} (relative to the last browse)`);
  } catch (e) {
    console.log(`  -> UNUSABLE: ${(e as Error).message}`);
  }

  console.log();
}

main().catch((e) => { console.error(`\nfailed: ${(e as Error).message}\n`); process.exit(1); });
