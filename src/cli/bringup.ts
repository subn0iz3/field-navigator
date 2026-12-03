// Bring-up against a live controller: pair, check HMAC auth and nonce
// handling, and capture gui_xml / guidata_xml / the room list.
//
//   npx tsx src/cli/bringup.ts --host 192.0.2.10 [--ip lan|<addr>] [--reuse]
//
// Pairs (which registers a remote) and GETs; it does NOT bind a room (see
// setup.ts). Captures go to capture/, gitignored: they hold project details
// and the pairing secret.

import { fileURLToPath } from "node:url";
import { writeFileSync, mkdirSync, readFileSync, existsSync, chmodSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { CerebellumClient, type StoredPairing } from "../client/cerebellumClient";
import { nodeHttpTransport } from "../transport/nodeHttp";
import { signRequest } from "../protocol/httpSign";
import { guiXmlPath, guiDataXmlPath } from "../protocol/constants";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name: string) => args.includes(`--${name}`);

const host = flag("host") ?? process.env.FIELDNAV_HOST ?? "";
if (!host) {
  console.error("no controller: pass --host <ip> or set FIELDNAV_HOST");
  process.exit(1);
}
const CAPTURE_DIR = fileURLToPath(new URL("../../capture/", import.meta.url));
const PAIRING_FILE = CAPTURE_DIR + "pairing.json";

/** Our IP on the interface that likely routes to the controller (same /24, else the first). */
function localIpToward(target: string): string {
  const nets = networkInterfaces();
  const prefix = target.split(".").slice(0, 3).join(".");
  const all = Object.values(nets).flatMap((a) => a ?? []).filter((a) => a.family === "IPv4" && !a.internal);
  return (all.find((a) => a.address.startsWith(prefix)) ?? all[0])?.address
    ?? (() => { throw new Error("no local IPv4 address"); })();
}

// Default: uniqueFrameIp(). `--ip lan` registers the LAN address; `--ip <addr>` any other.
const ipFlag = flag("ip");
const ipOverride = ipFlag === "lan" ? localIpToward(host) : ipFlag;

let pass = 0;
let fail = 0;
const ok = (label: string, detail = "") => { pass++; console.log(`  \x1b[32mPASS\x1b[0m ${label}${detail ? ` — ${detail}` : ""}`); };
const bad = (label: string, detail = "") => { fail++; console.log(`  \x1b[31mFAIL\x1b[0m ${label}${detail ? ` — ${detail}` : ""}`); };
const note = (label: string, detail = "") => console.log(`  \x1b[33mNOTE\x1b[0m ${label}${detail ? ` — ${detail}` : ""}`);

async function main() {
  mkdirSync(CAPTURE_DIR, { recursive: true });
  console.log(`\ncerebellum bring-up  controller=${host}:3001  frame-ip=${ipOverride ?? "(auto per-remote)"}\n`);

  const http = nodeHttpTransport({ host });

  // ── 1. Pair ────────────────────────────────────────────────────────────────
  console.log("1. pairing (X25519, urlencoded body as text/plain)");
  let client: CerebellumClient;
  if (has("reuse") && existsSync(PAIRING_FILE)) {
    const s: StoredPairing = JSON.parse(readFileSync(PAIRING_FILE, "utf8"));
    client = new CerebellumClient({ host, ip: ipOverride, http, paired: CerebellumClient.restore(s) });
    ok("reused stored pairing", `remoteId=${s.remoteId} ip=${s.ip}`);
  } else {
    client = new CerebellumClient({ host, ip: ipOverride, http });
    try {
      const p = await client.pair();
      ok("POST /tr2/<id>/key -> 32 raw bytes",
        `remoteId=${p.remoteId}`);
      // Holds the secret: this user only (the mode applies only on creation).
      writeFileSync(PAIRING_FILE, JSON.stringify(client.export(), null, 2), { mode: 0o600 });
      try { chmodSync(PAIRING_FILE, 0o600); } catch { /* best effort */ }
      console.log("       stored -> capture/pairing.json");
    } catch (e) {
      bad("pairing", (e as Error).message);
      console.log("\nCannot continue without a pairing.\n");
      process.exit(1);
    }
  }

  const id = client.remoteId!;
  const stored: StoredPairing = JSON.parse(readFileSync(PAIRING_FILE, "utf8"));
  const secret = Buffer.from(stored.sharedSecretHex, "hex");

  // guidata_xml is the auth canary: gui_xml 500s until a room is bound.
  const canary = guiDataXmlPath(id);

  // ── 2. HMAC auth, both directions ──────────────────────────────────────────
  console.log("\n2. HMAC request auth (canary: guidata_xml)");
  for (const upper of [true, false]) {
    const headers = signRequest({ sharedSecret: secret, originalUrl: canary, method: "GET", nonce: "0", upperHex: upper });
    const res = await http.request({ method: "GET", path: canary, headers });
    const label = `${upper ? "UPPER" : "lower"}case Authorization hex -> HTTP ${res.status}`;
    res.status === 200 ? ok(label) : bad(label, res.text().slice(0, 120));
  }
  // Negative control — proves a 200 means "signature verified", not "open route".
  const neg = await http.request({ method: "GET", path: canary, headers: { Authorization: "00".repeat(32), Nonce: "0" } });
  neg.status === 401
    ? ok("negative control: bad signature -> 401")
    : bad("negative control", `expected 401, got ${neg.status}`);

  // ── 3. Nonce enforcement ───────────────────────────────────────────────────
  console.log("\n3. nonce enforcement");
  const nonceHeaders = signRequest({ sharedSecret: secret, originalUrl: canary, method: "GET", nonce: "999999" });
  const nonceRes = await http.request({ method: "GET", path: canary, headers: nonceHeaders });
  nonceRes.status === 200
    ? ok("arbitrary nonce accepted", "the controller does not check nonces")
    : bad("arbitrary nonce rejected", `HTTP ${nonceRes.status} — this controller enforces nonces`);

  // ── 4. guidata_xml ─────────────────────────────────────────────────────────
  console.log("\n4. guidata_xml (live values / push actions)");
  try {
    const data = await client.guiDataXml();
    writeFileSync(CAPTURE_DIR + "guidata.xml", data);
    const keys = [...data.matchAll(/<element\s+key="([^"]+)"/g)].map((m) => m[1]);
    const push = [...data.matchAll(/callback="([^"]+)"/g)].map((m) => m[1]);
    ok("guidata_xml", `${data.length} bytes, ${keys.length} elements -> capture/guidata.xml`);
    if (push.length) note(`pushAction callbacks: ${[...new Set(push)].join(", ")}`);
    if (push.includes("SelectRoom")) {
      note("SelectRoom => this remote is not bound to a room yet", "run cli/setup.ts to bind one");
    }
  } catch (e) {
    bad("guidata_xml", (e as Error).message);
  }

  // ── 5. gui_xml ─────────────────────────────────────────────────────────────
  console.log("\n5. gui_xml (full layout)");
  const gui = await client.getRaw(guiXmlPath(id));
  if (gui.status === 200) {
    writeFileSync(CAPTURE_DIR + "gui.xml", gui.text);
    const screens = [...gui.text.matchAll(/<screen[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
    ok("gui_xml", `${gui.text.length} bytes, ${screens.length} screens -> capture/gui.xml`);
    if (gui.signatureValid !== undefined) {
      gui.signatureValid ? ok("response signature verified") : bad("response signature mismatch");
    }
  } else if (gui.status === 500) {
    note("gui_xml -> HTTP 500", "expected while unbound: there is no layout until a room is bound. Not an auth failure.");
  } else {
    bad("gui_xml", `HTTP ${gui.status}: ${gui.text.slice(0, 200)}`);
  }

  // ── 6. Room list (the FTUE list a real remote shows first) ─────────────────
  console.log("\n6. directory browse: ROOM_LIST");
  try {
    const xml = await client.directoryBrowse({ browseUri: "ROOM_LIST", offset: 0, limit: 50 });
    writeFileSync(CAPTURE_DIR + "roomlist.xml", xml);
    const rooms = [...xml.matchAll(/text="([^"]*)"[^>]*\/>\s*<onClick callback="FTUEInteraction"><param>([^<]+)<\/param>/g)]
      .map((m) => ({ name: m[1], setupPath: m[2] }));
    ok("ROOM_LIST", `${xml.length} bytes, ${rooms.length} rooms -> capture/roomlist.xml`);
    rooms.forEach((r) => console.log(`       ${r.name.padEnd(18)} ${r.setupPath}`));
  } catch (e) {
    bad("ROOM_LIST browse", (e as Error).message);
  }

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error("\nbring-up crashed:", e); process.exit(1); });
