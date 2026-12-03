// Send a UDP command and prove it landed, by diffing guidata_xml around it.
//
//   npx tsx src/cli/actuate.ts --command RoomCommand --params VOL_UP
//   npx tsx src/cli/actuate.ts --command RoomCommand --params VOL_UP,press --repeat 3
//
// cerebellum never replies on the UDP socket, so a guidata change is the only
// proof a frame was accepted. No change is INCONCLUSIVE (rejected, or accepted
// with no effect, e.g. volume on a powered-off room), never success.

import { fileURLToPath } from "node:url";
import { readFileSync, existsSync } from "node:fs";
import { CerebellumClient, type StoredPairing } from "../client/cerebellumClient";
import { nodeHttpTransport } from "../transport/nodeHttp";
import { nodeUdpTransport } from "../transport/nodeUdp";
import { parseGuiData } from "../gui/guiModel";

const argv = process.argv.slice(2);
const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };

const host = flag("host") ?? process.env.FIELDNAV_HOST ?? "";
if (!host) {
  console.error("no controller: pass --host <ip> or set FIELDNAV_HOST");
  process.exit(1);
}
const command = flag("command") ?? "RoomCommand";
const params = (flag("params") ?? "").split(",").filter(Boolean);
const repeat = parseInt(flag("repeat") ?? "1", 10);
const settleMs = parseInt(flag("settle") ?? "1200", 10);

const CAPTURE = fileURLToPath(new URL("../../capture/", import.meta.url));
const PAIRING_FILE = CAPTURE + "pairing.json";
if (!existsSync(PAIRING_FILE)) {
  console.error("No capture/pairing.json — run `npx tsx src/cli/bringup.ts` first.");
  process.exit(1);
}

const stored: StoredPairing = JSON.parse(readFileSync(PAIRING_FILE, "utf8"));
const client = new CerebellumClient({
  host,
  http: nodeHttpTransport({ host }),
  udp: nodeUdpTransport({ host }), // socket source ip is irrelevant; frame carries the ip
  paired: CerebellumClient.restore(stored),
});

const snapshot = async () => parseGuiData(await client.guiDataXml()).values;

function diff(before: Record<string, string>, after: Record<string, string>) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter((k) => before[k] !== after[k])
    .map((k) => ({ key: k, from: before[k] ?? "(absent)", to: after[k] ?? "(absent)" }));
}

async function main() {
  console.log(`\nactuate  ${host}  remote=${stored.remoteId}  src-ip=${stored.ip}`);
  console.log(`command  ${command} ${params.join(" ")}${repeat > 1 ? `  x${repeat}` : ""}\n`);

  const before = await snapshot();
  console.log(`  before: ${Object.keys(before).length} values (volume=${before.volume ?? "n/a"})`);

  for (let i = 0; i < repeat; i++) {
    await client.sendCommand({ command, params });
    console.log(`  sent ${i + 1}/${repeat}`);
    await new Promise((r) => setTimeout(r, 250));
  }

  await new Promise((r) => setTimeout(r, settleMs));
  const after = await snapshot();
  console.log(`  after : ${Object.keys(after).length} values (volume=${after.volume ?? "n/a"})\n`);

  const changes = diff(before, after);
  if (changes.length) {
    console.log(`  \x1b[32mCHANGED\x1b[0m — the controller acted on our UDP frame:`);
    for (const c of changes) console.log(`    ${c.key}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`);
    console.log("\n  UDP command channel VERIFIED end to end.\n");
    process.exit(0);
  }

  console.log("  \x1b[33mINCONCLUSIVE\x1b[0m — no guidata change.");
  console.log("    Either the frame was rejected, or it was accepted and had no");
  console.log("    observable effect (e.g. volume while the room is powered off).");
  console.log("    Try a command with unconditional effect, or check device state out of band.\n");
  process.exit(2);
}

main().catch((e) => { console.error("\nactuate failed:", e.message); process.exit(1); });
