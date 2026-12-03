// Verify UDP framing and signing without depending on device state, using the
// SIGNATURE_MISMATCH counter from the signed /statistics route:
//
//   1. a frame with a WRONG signature  -> counter must increment (frames arrive
//      and are checked)
//   2. a correctly signed frame        -> counter must NOT increment
//
//   npx tsx src/cli/udpverify.ts [--host 192.0.2.10]

import { fileURLToPath } from "node:url";
import { readFileSync, existsSync } from "node:fs";
import { CerebellumClient, type StoredPairing } from "../client/cerebellumClient";
import { nodeHttpTransport } from "../transport/nodeHttp";
import { nodeUdpTransport } from "../transport/nodeUdp";
import { buildDatagram } from "../protocol/udpCommand";

const argv = process.argv.slice(2);
const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const host = flag("host") ?? process.env.FIELDNAV_HOST ?? "";
if (!host) {
  console.error("no controller: pass --host <ip> or set FIELDNAV_HOST");
  process.exit(1);
}

const CAPTURE = fileURLToPath(new URL("../../capture/", import.meta.url));
const PAIRING_FILE = CAPTURE + "pairing.json";
if (!existsSync(PAIRING_FILE)) {
  console.error("No capture/pairing.json — run `npx tsx src/cli/bringup.ts` first.");
  process.exit(1);
}

const stored: StoredPairing = JSON.parse(readFileSync(PAIRING_FILE, "utf8"));
const secret = Buffer.from(stored.sharedSecretHex, "hex");
const http = nodeHttpTransport({ host });
const client = new CerebellumClient({ host, http, paired: CerebellumClient.restore(stored) });
const udp = nodeUdpTransport({ host }); // socket source ip is irrelevant; frame carries the ip

/** Read one counter from the signed /statistics route (0 if not present yet). */
async function counter(name: string): Promise<number> {
  const body = await client.get("/statistics");
  const stats = JSON.parse(body).statistics ?? {};
  return Number(stats[name] ?? 0);
}

const goodFrame = buildDatagram({ sharedSecret: secret, ip: stored.ip, command: "RoomCommand", params: ["CANCEL", "press"] });
const badFrame = goodFrame.slice(0, -64) + "0".repeat(64); // valid framing, wrong signature

const settle = (ms = 1200) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log(`\nUDP protocol verification  ${host}  remote=${stored.remoteId}  src-ip=${stored.ip}\n`);

  const base = await counter("SIGNATURE_MISMATCH");
  console.log(`  SIGNATURE_MISMATCH baseline: ${base}`);

  await udp.send(badFrame);
  console.log("  sent BAD-signature frame");
  await settle();
  const afterBad = await counter("SIGNATURE_MISMATCH");
  console.log(`  SIGNATURE_MISMATCH now:      ${afterBad}  (${afterBad > base ? "+" : ""}${afterBad - base})`);

  await udp.send(goodFrame);
  console.log("  sent GOOD-signature frame");
  await settle();
  const afterGood = await counter("SIGNATURE_MISMATCH");
  console.log(`  SIGNATURE_MISMATCH now:      ${afterGood}  (${afterGood > afterBad ? "+" : ""}${afterGood - afterBad})\n`);

  await udp.close();

  const reachedHandler = afterBad > base;
  const goodAccepted = afterGood === afterBad;

  if (reachedHandler && goodAccepted) {
    console.log("  \x1b[32mVERIFIED\x1b[0m — bad frame counted as a mismatch (our datagram reaches the");
    console.log("           UDP handler and is verified); good frame did NOT (our HMAC over");
    console.log("           the signed span matches). UDP command channel is correct end to end.\n");
    process.exit(0);
  }
  if (!reachedHandler) {
    console.log("  \x1b[31mFAIL\x1b[0m — bad frame did not bump SIGNATURE_MISMATCH. Either frames are");
    console.log("         not reaching cerebellum's UDP handler, or this counter flushed");
    console.log("         mid-run (it resets periodically). Re-run; if persistent, investigate delivery.\n");
    process.exit(2);
  }
  console.log("  \x1b[31mFAIL\x1b[0m — good frame ALSO bumped SIGNATURE_MISMATCH: our signature is wrong.\n");
  process.exit(3);
}

main().catch((e) => { console.error("\nudpverify failed:", e.message); process.exit(1); });
