// Local bridge: the desktop half of Field Navigator.
//
//   npx tsx src/server/bridge.ts [--host 192.0.2.10] [--port 8880] [--ip lan|unique|<addr>] [--no-open]
//
//   browser  --HTTP-->  bridge  --signed HTTP-->  cerebellum :3001   (gui, data)
//                              --signed UDP  -->  cerebellum :3201   (commands)
//            <--SSE---         <--UDP push----    cerebellum         (updates)
//
// A browser cannot use UDP or reach the controller (no CORS), so the page talks
// to this process. The pairing secret stays here. On Android the page runs the
// client itself instead (web/directBackend.ts).

import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import http from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, existsSync, writeFileSync, mkdirSync, unlinkSync, chmodSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { createHash } from "node:crypto";
import { CerebellumClient, type StoredPairing } from "../client/cerebellumClient";
import { nodeHttpTransport } from "../transport/nodeHttp";
import { nodeUdpTransport } from "../transport/nodeUdp";
import { discoverControllers } from "../transport/nodeDiscovery";
import { nodePushListener } from "../transport/nodePushListener";
import { parsePushUpdate } from "../protocol/pushUpdate";
import { planMedia, isLazyMiss } from "../gui/mediaUrl";
import { LIST_PAGE_SIZE, CEREBELLUM_PUSH_PORT } from "../protocol/constants";
import { parseGuiData } from "../gui/guiModel";
import { buildGlyphTable } from "./glyphTable";
import { serialiser } from "./serialise";
import { refusal } from "./requestGuard";
import {
  REGISTERED_REMOTES_PATH, addressHeldNote, chooseIdentity, knownIdsOf,
  pairingRecord, parseRegisteredRemotes, type RegisteredRemotes,
} from "../client/identity";
import type { GlyphTables } from "../gui/fontDecode";

/** Non-lz4 image resizes are generated lazily; retry briefly (see mediaUrl.ts). */
const MEDIA_RETRIES = 5;
const MEDIA_RETRY_MS = 300;

/** cerebellum build this was tested against; others get a warning, not a refusal. */
const VERIFIED_VERSION = "1.80.2";

/** Fonts the controller serves for the remote to download. */
const FONT_PATH = (style: string) => `/tr2assets/tr2fonts/${style}/E000E0FF.font.gz`;

const argv = process.argv.slice(2);
const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };

/** Baked in by esbuild `define` (a packaged binary has no package.json); "dev" under tsx. */
declare const __APP_VERSION__: string | undefined;
const VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";

if (argv.includes("--version") || argv.includes("-v")) {
  console.log(`field-navigator ${VERSION} (node ${process.versions.node}, ${process.platform}-${process.arch})`);
  process.exit(0);
}

// No controller is the normal first-run state: the page discovers one.
// --host / FIELDNAV_HOST skip the picker.
let host = flag("host") ?? process.env.FIELDNAV_HOST ?? "";
// Above 1024: Linux reserves lower ports for root.
const port = parseInt(flag("port") ?? "8880", 10);
// Checkout root. Inside a single-file executable import.meta.url has no base
// and this throws, but nothing packaged reads from ROOT.
const ROOT = (() => {
  try { return fileURLToPath(new URL("../../", import.meta.url)); }
  catch { return process.cwd() + "/"; }
})();

/**
 * Are we a single-file executable rather than a checkout?
 *
 * Required synchronously: the SEA entry is CommonJS, so no top-level await.
 * `node:sea` is absent on older runtimes, hence the try.
 */
const sea: { isSea?(): boolean; getAsset?(k: string, e?: string): unknown } | undefined = (() => {
  // process.execPath, not import.meta.url: the latter has no path inside a SEA.
  try { return createRequire(process.execPath)("node:sea"); } catch { return undefined; }
})();
const IS_SEA = sea?.isSea?.() === true;

/**
 * Where pairing state and caches live. A checkout uses `capture/`, shared with
 * the CLIs; a packaged binary uses the per-user data directory, since its
 * install directory may not be writable and this holds the pairing SECRET.
 */
function dataDir(): string {
  if (process.platform === "win32") {
    return (process.env.LOCALAPPDATA ?? homedir()) + "\\field-navigator\\";
  }
  if (process.platform === "darwin") {
    return homedir() + "/Library/Application Support/field-navigator/";
  }
  return (process.env.XDG_DATA_HOME ?? homedir() + "/.local/share") + "/field-navigator/";
}

const CAPTURE_DIR = IS_SEA ? dataDir() : ROOT + "capture/";
const PAIRING_FILE = CAPTURE_DIR + "pairing.json";
/**
 * Write the pairing (it contains the secret) readable by this user only. The
 * mode option applies only to a file being created, hence the chmod as well;
 * Windows ignores both, and its per-user profile directory already does the job.
 */
function writePairing(json: string) {
  writeFileSync(PAIRING_FILE, json, { mode: 0o600 });
  try { chmodSync(PAIRING_FILE, 0o600); } catch { /* best effort */ }
}

/** The controller we paired with last time, if this install has run before. */
function rememberedHost(): string | undefined {
  try {
    const h = readPairingFile()?.host;
    return typeof h === "string" && h ? h : undefined;
  } catch { return undefined; }
}

function localIpToward(target: string): string {
  const prefix = target.split(".").slice(0, 3).join(".");
  const all = Object.values(networkInterfaces()).flatMap((a) => a ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal);
  return (all.find((a) => a.address.startsWith(prefix)) ?? all[0])?.address ?? "127.0.0.1";
}

let httpTransport = host ? nodeHttpTransport({ host }) : undefined;
let client: CerebellumClient | undefined;
let ip = "";
/** Why push is off, when another remote holds our address (see identity.ts). */
let addressNote: string | undefined;

/** Connected to a controller yet? The first run is not. */
const connected = () => Boolean(client && httpTransport);

/**
 * Point at a controller and pair with it. Safe to call again with a different
 * address: the client, transport and push listener are all rebuilt.
 */
async function connectTo(newHost: string): Promise<CerebellumClient> {
  host = newHost;
  httpTransport = nodeHttpTransport({ host });
  client = undefined;
  glyphsPromise = undefined;      // fonts belong to the controller we just left
  return ensureClient();
}

/**
 * What pairing.json holds. After a reset it keeps only `remoteIds`, so the ids
 * this install used are never mistaken for someone else's (see identity.ts).
 */
function readPairingFile(): (Partial<StoredPairing> & { host?: string; remoteIds?: unknown }) | undefined {
  try { return JSON.parse(readFileSync(PAIRING_FILE, "utf8")); } catch { return undefined; }
}

/** The controller's registration table, or undefined if it cannot be read. */
async function registeredRemotes(): Promise<RegisteredRemotes | undefined> {
  try {
    const r = await httpTransport!.request({ method: "GET", path: REGISTERED_REMOTES_PATH });
    return r.status === 200 ? parseRegisteredRemotes(r.text()) : undefined;
  } catch {
    return undefined;
  }
}

async function ensureClient(): Promise<CerebellumClient> {
  if (client) return client;
  if (!host || !httpTransport) throw new Error("no controller selected");
  mkdirSync(CAPTURE_DIR, { recursive: true, mode: 0o700 });
  // Source address does not matter (the frame's ip field does), so the OS picks.
  const udp = nodeUdpTransport({ host });

  const file = readPairingFile();
  const stored = file?.sharedSecretHex ? (file as StoredPairing) : undefined;
  const known = knownIdsOf(file);

  // Default: the LAN address, since push updates are sent to the registered
  // ip, unless another remote already holds it (identity.ts). `--ip unique`
  // or `--ip <addr>` skips the check and registers what was asked for.
  const ipFlag = flag("ip");
  // After a reset only the id list is left: reuse the latest id, as a
  // hardware remote keeps its id, rather than adding another remote to the
  // project. Re-pairing re-keys it either way.
  let remoteId: string | undefined = stored?.remoteId ?? known[known.length - 1];
  let ipOverride: string | undefined;
  let lan: string | undefined;
  let heldBy: string | undefined;
  if (ipFlag === "unique") {
    ipOverride = undefined;
  } else if (ipFlag && ipFlag !== "lan") {
    ipOverride = ipFlag;
  } else {
    lan = localIpToward(host);
    const choice = chooseIdentity({ table: await registeredRemotes(), lanIp: lan, mine: remoteId, knownIds: known });
    remoteId = choice.remoteId;
    ipOverride = choice.ip;
    heldBy = choice.addressHeldBy;
  }

  client = new CerebellumClient({
    host, ip: ipOverride, http: httpTransport!, udp,
    paired: stored ? CerebellumClient.restore(stored) : undefined,
  });
  // Re-register on every start, as the hardware does. cerebellum forgets
  // registrations on restart; signed HTTP keeps working but pushes stop.
  // Re-POSTing /key rotates the secret and re-registers the ip; the room
  // binding is keyed by remoteId in the project and survives.
  const p = await client.pair(remoteId);
  ip = client.ip;
  writePairing(JSON.stringify(pairingRecord(client.export(), host, known), null, 2));
  console.log(remoteId
    ? `  registered ${p.remoteId} (frame-ip ${ip})`
    : `  paired as ${p.remoteId} (frame-ip ${ip}) -> ${PAIRING_FILE}`);

  addressNote = addressHeldNote({ addressHeldBy: heldBy }, lan, ip);
  if (addressNote) console.log(`  ! ${addressNote}`);
  return client;
}

/** web/ file: embedded in the executable when packaged, on disk in a checkout. */
function pageAsset(name: string): string {
  if (IS_SEA) return sea!.getAsset!(name, "utf8") as string;
  return readFileSync(ROOT + "web/" + name, "utf8");
}

/**
 * Bundle web/app.ts per request (checkout only), so the page runs the same
 * parser/renderer the tests cover and an edit shows on reload.
 */
async function buildClient(): Promise<string> {
  const esbuild = await import("esbuild");
  const out = await esbuild.build({
    entryPoints: [ROOT + "web/app.ts"],
    // iife, not esm: the Android shell loads the bundle from file://, where a
    // module script is refused.
    bundle: true, format: "iife", target: "es2020",
    write: false, logLevel: "silent",
    define: { __APP_VERSION__: JSON.stringify(VERSION) },
  });
  return out.outputFiles[0].text;
}

/**
 * Decode the icon fonts served by the connected controller. Glyph sets differ
 * between controller builds under the same filename, so nothing is bundled.
 * Each decoded table is also written to the data directory, keyed by hash.
 */
let glyphsPromise: Promise<GlyphTables> | undefined;

function loadGlyphs(): Promise<GlyphTables> {
  glyphsPromise ??= (async () => {
    const out: GlyphTables = { symbol: {}, smallsymbol: {} };
    for (const style of ["symbol", "smallsymbol"] as const) {
      try {
        const r = await httpTransport!.request({ method: "GET", path: FONT_PATH(style) });
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
        const gz = Buffer.from(r.body);
        const hash = createHash("md5").update(gz).digest("hex").slice(0, 12);
        out[style] = buildGlyphTable(gz);
        const cache = `${CAPTURE_DIR}glyphs-${style}-${hash}.json`;
        if (!existsSync(cache)) writeFileSync(cache, JSON.stringify(out[style]));
        console.log(`  fonts: ${style} ${Object.keys(out[style]).length} glyphs (md5 ${hash})`);
      } catch (e) {
        // Non-fatal: the panel still renders, icons fall back to their codepoint.
        out[style] = {};
        console.log(`  fonts: ${style} unavailable (${(e as Error).message}) — icons will not draw`);
      }
    }
    return out;
  })();
  return glyphsPromise;
}

/**
 * Log the controller's build against VERIFIED_VERSION, and how many of its
 * gui_xml icons the loaded glyphs can draw.
 */
async function reportCompatibility(c: CerebellumClient): Promise<void> {
  try {
    const data = parseGuiData(await c.guiDataXml());
    const version = data.version ?? "unknown";
    const base = version.split("-")[0];
    console.log(`  cerebellum ${version}`);
    if (base !== VERIFIED_VERSION) {
      console.log(`  ! contract verified against ${VERIFIED_VERSION}; this controller is ${base}.`);
      console.log("    Protocol details have changed between builds before.");
    }

    const gui = await c.guiXml().catch(() => "");
    if (!gui) return;
    const glyphs = await loadGlyphs();
    const pairs = new Map<string, { font: string; ch: string }>();
    for (const tag of gui.match(/<(?:icon|button)\b[^>]*>/g) ?? []) {
      const ch = /icoChar="#?([0-9A-Fa-f]{4})"/.exec(tag)?.[1];
      if (!ch) continue;
      const font = /icoFont="([^"]*)"/.exec(tag)?.[1] ?? "symbol";
      pairs.set(`${font}/${ch.toUpperCase()}`, { font, ch: ch.toUpperCase() });
    }
    if (!pairs.size) return;
    const missing = [...pairs.values()].filter(
      (p) => !(p.font === "smallsymbol" ? glyphs.smallsymbol : glyphs.symbol)[p.ch],
    );
    const pct = Math.round(((pairs.size - missing.length) / pairs.size) * 100);
    console.log(`  icons: ${pairs.size - missing.length}/${pairs.size} glyphs available (${pct}%)`);
    if (missing.length) {
      console.log(`  ! missing: ${missing.map((m) => `${m.font}/${m.ch}`).join(" ")}`);
    }
  } catch (e) {
    console.log(`  compatibility check skipped: ${(e as Error).message}`);
  }
}

/**
 * Push updates, relayed to the page over SSE once verified. Only arrives when
 * the registered ip is reachable; a GUI reload is announced nowhere else.
 */
const sseClients = new Set<http.ServerResponse>();
let pushStats = { received: 0, verified: 0, rejected: 0, reloads: 0 };

function relay(event: string, data: string) {
  const frame = `event: ${event}\ndata: ${data.replace(/\n/g, " ")}\n\n`;
  for (const res of sseClients) res.write(frame);
}

// Held so a reset can release the port before the next connect rebinds it.
let pushListener: { close(): Promise<void> } | undefined;

/** Release the push socket, if one is open. */
function stopPushListener() {
  const l = pushListener;
  pushListener = undefined;
  l?.close().catch(() => { /* already gone */ });
}

async function startPushListener(c: CerebellumClient) {
  stopPushListener();
  const secret = c.export().sharedSecretHex;
  const key = Uint8Array.from((secret.match(/../g) ?? []).map((b) => parseInt(b, 16)));
  const listener = nodePushListener({
    onError: (e) => console.log(`  ! push: ${e.message}`),
    onMessage: (text) => {
      pushStats.received++;
      let update;
      try { update = parsePushUpdate(text, key); }
      catch (e) { pushStats.rejected++; console.log(`  ! push: ${(e as Error).message}`); return; }
      if (!update.verified) {
        // Kept so a signature mismatch can be diagnosed offline.
        pushStats.rejected++;
        console.log(`  ! push: Push Update signature is wrong (${text.length} chars)`);
        try { writeFileSync(`${CAPTURE_DIR}push-rejected.txt`, text); } catch {}
        return;
      }
      pushStats.verified++;
      if (update.reloadGui) { pushStats.reloads++; console.log("  push: gui reload"); }
      relay(update.reloadGui ? "reload" : "guidata", update.xml);
    },
  });
  pushListener = listener;
  try {
    await listener.listening;
    console.log(`  push: listening on udp/${CEREBELLUM_PUSH_PORT} as ${ip}`);
  } catch (e) {
    console.log(`  ! push: cannot listen on ${CEREBELLUM_PUSH_PORT} (${(e as Error).message}) — falling back to polling`);
  }
}

/** Directory browses run one at a time -- see src/server/serialise.ts. */
const serialiseDirectory = serialiser();

const send = (res: http.ServerResponse, status: number, body: string | Buffer, type = "application/json") => {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
};

const readBody = (req: http.IncomingMessage) =>
  new Promise<string>((resolve) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => resolve(b));
  });

const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
  const url = new URL(req.url ?? "/", `http://localhost:${port}`);
  const refused = refusal({ method: req.method, pathname: url.pathname, headers: req.headers }, port);
  if (refused) return send(res, refused.status, JSON.stringify({ error: refused.error }));
  try {
    // Routes that serve the page or drive setup work with no controller.
    const NO_CONTROLLER_NEEDED = new Set([
      "/", "/index.html", "/app.js", "/api/status", "/api/discover", "/api/connect",
    ]);
    if (!NO_CONTROLLER_NEEDED.has(url.pathname) && !connected()) {
      return send(res, 409, JSON.stringify({ error: "no controller selected" }));
    }
    const c = connected() ? await ensureClient() : undefined as unknown as CerebellumClient;

    switch (url.pathname) {
      case "/":
      case "/index.html":
        return send(res, 200, pageAsset("index.html"), "text/html; charset=utf-8");
      case "/app.js":
        // Packaged: embedded at build time. Checkout: bundled now.
        return send(res, 200, IS_SEA ? pageAsset("app.js") : await buildClient(),
                    "text/javascript; charset=utf-8");

      case "/api/status":
        return send(res, 200, JSON.stringify({
          connected: connected(), host, ip, version: VERSION,
          remoteId: c?.remoteId, paired: c?.isPaired ?? false,
          ...(addressNote ? { note: addressNote } : {}),
        }));

      case "/api/discover": {
        const found = await discoverControllers({ timeoutMs: 4000 });
        console.log(`  discover: ${found.length} controller(s)`);
        return send(res, 200, JSON.stringify(found));
      }

      case "/api/reset": {
        // Back to first run, for when the controller is gone or no longer
        // accepts our key. The pairing and its secret are dropped; the ids
        // this install used are kept, so a later pairing at an address one of
        // them still holds takes it back instead of treating it as a stranger's
        // (identity.ts). Taking it back also keeps its room binding.
        try {
          const ids = knownIdsOf(readPairingFile());
          if (ids.length) writePairing(JSON.stringify({ remoteIds: ids }, null, 2));
          else if (existsSync(PAIRING_FILE)) unlinkSync(PAIRING_FILE);
        } catch { /* already gone */ }
        addressNote = undefined;
        client = undefined;
        httpTransport = undefined;
        glyphsPromise = undefined;
        host = "";
        ip = "";
        stopPushListener();
        console.log("  reset: pairing forgotten, back to controller selection");
        return send(res, 200, JSON.stringify({ ok: true }));
      }

      case "/api/connect": {
        const target = url.searchParams.get("host")?.trim();
        if (!target) return send(res, 400, JSON.stringify({ error: "host required" }));
        try {
          const picked = await connectTo(target);
          await startPushListener(picked);
          await reportCompatibility(picked);
          console.log(`  connected to ${target}`);
          return send(res, 200, JSON.stringify({ ok: true, host: target, remoteId: picked.remoteId }));
        } catch (e) {
          console.error(`  connect ${target} failed: ${(e as Error).message}`);
          return send(res, 502, JSON.stringify({ error: (e as Error).message }));
        }
      }

      case "/api/gui":
        return send(res, 200, await c.guiXml(), "application/xml; charset=utf-8");

      case "/api/guidata":
        return send(res, 200, await c.guiDataXml(), "application/xml; charset=utf-8");

      case "/api/events": {
        // Server-sent events: push updates forwarded to the page.
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
          "Connection": "keep-alive",
        });
        res.write("retry: 2000\n\n");
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      case "/api/push-stats":
        return send(res, 200, JSON.stringify(pushStats));

      case "/api/glyphs":
        return send(res, 200, JSON.stringify(await loadGlyphs()));

      case "/api/browse": {
        const browseUri = url.searchParams.get("browseUri") ?? "ROOM_LIST";
        const offset = Number(url.searchParams.get("offset") ?? 0);
        const limit = Number(url.searchParams.get("limit") ?? LIST_PAGE_SIZE);
        // `mode=reload` re-reads the current level instead of navigating; see
        // reloadList in web/app.ts.
        const mode = url.searchParams.get("mode") ?? undefined;
        const xml = await serialiseDirectory(() => c.directoryBrowse({ browseUri, offset, limit, mode }));
        return send(res, 200, xml, "application/xml; charset=utf-8");
      }

      // /directory/listback takes no parameters: it steps the controller's
      // directory cursor back one level (popList in web/app.ts).
      case "/api/listback":
        return send(res, 200, await serialiseDirectory(() => c.directoryListback()),
          "application/xml; charset=utf-8");

      case "/api/setup": {
        const roomId = url.searchParams.get("room");
        if (!roomId) return send(res, 400, JSON.stringify({ error: "room required" }));
        await c.setupRoom(roomId);
        return send(res, 200, JSON.stringify({ ok: true, roomId }));
      }

      case "/api/command": {
        const { command, params } = JSON.parse((await readBody(req)) || "{}");
        if (!command) return send(res, 400, JSON.stringify({ error: "command required" }));
        await c.sendCommand({ command, params });
        console.log(`  UDP -> ${command} ${(params ?? []).join(" ")}`);
        return send(res, 200, JSON.stringify({ ok: true }));
      }

      case "/media": {
        // contentId has three shapes with different homes; see src/gui/mediaUrl.ts.
        const contentId = url.searchParams.get("contentId");
        if (!contentId) return send(res, 400, "missing contentId", "text/plain");

        const plan = planMedia(contentId);
        if (plan.kind === "none") return send(res, 404, "no image", "text/plain");
        if (plan.kind === "builtin") {
          return send(res, 404, `${plan.name} is built into the hardware remote, not served by the controller`, "text/plain");
        }

        for (let attempt = 0; attempt < MEDIA_RETRIES; attempt++) {
          const r = await httpTransport!.request({ method: "GET", path: plan.path });
          const body = Buffer.from(r.body);
          const type = r.headers["content-type"];
          if (r.status !== 200) return send(res, r.status, body, type ?? "text/plain");
          if (!isLazyMiss(type, body)) return send(res, 200, body, type ?? "image/png");
          await new Promise((r2) => setTimeout(r2, MEDIA_RETRY_MS));
        }
        return send(res, 504, "imagecache still generating", "text/plain");
      }

      default:
        return send(res, 404, JSON.stringify({ error: "not found" }));
    }
  } catch (e) {
    const message = (e as Error).message;
    console.error(`  ! ${url.pathname}: ${message}`);
    // Keep an upstream 401/403: the page treats it as "pairing no longer
    // accepted", which needs a new identity rather than a retry.
    const upstream = /HTTP (401|403)\b/.exec(message);
    if (upstream) return send(res, Number(upstream[1]), JSON.stringify({ error: message }));
    return send(res, 500, JSON.stringify({ error: message }));
  }
};

// Loopback only: the bridge has no login, and whoever reaches it drives the
// controller. See requestGuard.ts for what else is checked.
const server = http.createServer(handle);
// "localhost" is ::1 first on some systems (Windows); serve that too where the
// machine has IPv6. 127.0.0.1 alone is enough everywhere else.
const server6 = http.createServer(handle);
server6.on("error", () => { /* no IPv6 loopback, or the port is taken there */ });

/** Open the UI in the user's browser; `--no-open` for headless runs. */
function openBrowser(url: string) {
  if (argv.includes("--no-open")) return;
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : process.platform === "darwin" ? ["open", [url]]
    : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});      // no browser (a server, a container) is fine
    child.unref();
  } catch { /* likewise */ }
}

server.listen(port, "127.0.0.1", () => {
  server6.listen(port, "::1");
  const url = `http://localhost:${port}`;
  console.log(`\nfield-navigator ${VERSION}${IS_SEA ? " (packaged)" : ""}\n  ui : ${url}`);
  if (host) {
    console.log(`  controller : ${host} (given)\n`);
    ensureClient()
      .then(async (c) => { await startPushListener(c); return c; })
      .then(reportCompatibility)
      .catch((e) => console.error("pairing failed:", e.message));
  } else if (rememberedHost()) {
    // Reconnect to the last controller; if it is gone the page shows the picker.
    const remembered = rememberedHost()!;
    console.log(`  controller : ${remembered} (remembered)\n`);
    connectTo(remembered)
      .then(async (c) => { await startPushListener(c); return c; })
      .then(reportCompatibility)
      .catch((e) => {
        console.error(`  ${remembered} did not answer (${e.message}) — choose one in the browser`);
        client = undefined;
        httpTransport = undefined;
        host = "";
      });
  } else {
    // Nothing to pair with yet -- the page runs discovery and asks.
    console.log(`  controller : none yet — choose one in the browser\n`);
  }
  openBrowser(url);
});
