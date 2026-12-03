// Bind the paired remote to a room (FTUE), then capture the real GUI.
//
//   npx tsx src/cli/setup.ts --room 18 [--host 192.0.2.10]
//   npx tsx src/cli/setup.ts --list          # just show the room list
//
// This CHANGES THE PROJECT: POST /tr2/<id>/setup/<roomId> adds this remote to
// the room. Re-running with a different --room re-binds.

import { fileURLToPath } from "node:url";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { CerebellumClient, type StoredPairing } from "../client/cerebellumClient";
import { nodeHttpTransport } from "../transport/nodeHttp";
import { parseListContent } from "../gui/listModel";
import { parseFtueSetup } from "../gui/listNav";

const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const host = flag("host") ?? process.env.FIELDNAV_HOST ?? "";
if (!host) {
  console.error("no controller: pass --host <ip> or set FIELDNAV_HOST");
  process.exit(1);
}
const CAPTURE_DIR = fileURLToPath(new URL("../../capture/", import.meta.url));
const PAIRING_FILE = CAPTURE_DIR + "pairing.json";

if (!existsSync(PAIRING_FILE)) {
  console.error("No capture/pairing.json — run `npx tsx src/cli/bringup.ts` first.");
  process.exit(1);
}

const stored: StoredPairing = JSON.parse(readFileSync(PAIRING_FILE, "utf8"));
const http = nodeHttpTransport({ host });
const client = new CerebellumClient({ host, ip: stored.ip, http, paired: CerebellumClient.restore(stored) });

// Same parser as the UI, which only accepts a well-formed /setup/<roomId> path
// (so e.g. a "Try again now" row is not offered as a room).
const parseRooms = (xml: string) =>
  parseListContent(xml).rows.flatMap((row) => {
    const setup = row.events.map(parseFtueSetup).find(Boolean);
    if (!setup) return [];
    const text = row.children.find((c) => c.tag === "textView" && c.attrs.text)?.attrs.text;
    return [{ name: text ?? `room ${setup.roomId}`, roomId: setup.roomId }];
  });

async function main() {
  const xml = await client.directoryBrowse({ browseUri: "ROOM_LIST", offset: 0, limit: 64 });
  const rooms = parseRooms(xml);

  if (args.includes("--list") || !flag("room")) {
    console.log(`\nRooms on ${host}:\n`);
    rooms.forEach((r) => console.log(`  ${r.roomId.padStart(5)}  ${r.name}`));
    console.log(`\nBind with:  npx tsx src/cli/setup.ts --room <id>\n`);
    return;
  }

  const roomId = flag("room")!;
  const room = rooms.find((r) => r.roomId === roomId);
  console.log(`\nBinding remote ${stored.remoteId} -> room ${roomId}${room ? ` (${room.name})` : ""} on ${host}`);
  console.log("  (project change: this remote is added to the room)\n");

  await client.setupRoom(roomId);
  console.log("  POST /setup ok");

  // gui_xml 500s for a moment after binding; retry.
  for (let attempt = 1; attempt <= 10; attempt++) {
    const gui = await client.getRaw(`/tr2/${stored.remoteId}/gui_xml`);
    if (gui.status === 200 && gui.text.length) {
      writeFileSync(CAPTURE_DIR + "gui.xml", gui.text);
      const screens = [...gui.text.matchAll(/<screen[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
      console.log(`  gui_xml ok: ${gui.text.length} bytes, ${screens.length} screens -> capture/gui.xml`);
      console.log(`  screens: ${screens.slice(0, 12).join(", ")}${screens.length > 12 ? ", …" : ""}`);

      const data = await client.guiDataXml();
      writeFileSync(CAPTURE_DIR + "guidata.xml", data);
      const keys = [...data.matchAll(/<element\s+key="([^"]+)"/g)].map((m) => m[1]);
      console.log(`  guidata_xml: ${data.length} bytes, ${keys.length} elements -> capture/guidata.xml`);
      return;
    }
    console.log(`  gui_xml attempt ${attempt}: HTTP ${gui.status} — waiting for the room binding to publish…`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.error("\ngui_xml never became available. Check the remote in Composer, then retry.");
  process.exit(1);
}

main().catch((e) => { console.error("\nsetup failed:", e.message); process.exit(1); });
