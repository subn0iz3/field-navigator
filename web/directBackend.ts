// The Android backend: the same CerebellumClient the bridge runs, hosted in the
// WebView over native transports, talking to the controller directly.

import { CerebellumClient, type StoredPairing } from "../src/client/cerebellumClient";
import {
  REGISTERED_REMOTES_PATH, addressHeldNote, chooseIdentity,
  parseRegisteredRemotes, type IdentityChoice, type RegisteredRemotes,
} from "../src/client/identity";
import { nativeHttpTransport } from "../src/transport/nativeHttp";
import { nativeUdpTransport } from "../src/transport/nativeUdp";
import {
  nativeDiscover, nativeHttp, nativeLocalIp, nativeStore, nativeUdpListen,
} from "../src/transport/nativeBridge";
import {
  SDDP_ADDRESS, SDDP_PORT, mergeController, parseAnnouncement, searchRequest,
  type Controller,
} from "../src/protocol/discovery";
import { parsePushUpdate } from "../src/protocol/pushUpdate";
import { CEREBELLUM_PUSH_PORT } from "../src/protocol/constants";
import { planMedia } from "../src/gui/mediaUrl";
import { loadGlyphsFromController } from "./browserGlyphs";
import { APP_VERSION } from "./version";
import {
  BackendError, type Backend, type BrowseQuery,
  type FoundController, type PushHandlers, type StatusInfo,
} from "./backend";

/** SharedPreferences key holding the pairing and the controller it belongs to. */
const PAIRING_KEY = "pairing";

/** This device's remote id, kept SEPARATELY from the pairing so a reset keeps it. See remoteIdFor. */
const REMOTE_ID_KEY = "remoteId";

/**
 * Every remote id this install has paired as (a JSON array). An id found on the
 * controller is only ever taken over if it is in here: see identityFor.
 */
const KNOWN_IDS_KEY = "remoteIds";

type StoredWithHost = StoredPairing & { host: string };

/** Lift the HTTP status out of the client's error message. */
function asBackendError(e: unknown): BackendError {
  const message = e instanceof Error ? e.message : String(e);
  const status = /HTTP (\d{3})\b/.exec(message);
  return new BackendError(message, status ? Number(status[1]) : 0);
}

export class DirectBackend implements Backend {
  private client?: CerebellumClient;
  private host = "";
  private connecting?: Promise<CerebellumClient>;

  private stored(): StoredWithHost | undefined {
    const raw = nativeStore.get(PAIRING_KEY);
    if (!raw) return undefined;
    try { return JSON.parse(raw) as StoredWithHost; } catch { return undefined; }
  }

  /**
   * The client, re-registering (re-POSTing /key) on every start as the bridge
   * does; see ensureClient in src/server/bridge.ts.
   */
  private ensureClient(): Promise<CerebellumClient> {
    if (this.client) return Promise.resolve(this.client);
    if (this.connecting) return this.connecting;

    const stored = this.stored();
    if (!stored) return Promise.reject(new BackendError("no controller paired"));

    this.connecting = (async () => {
      // Re-register under an identity whose commands resolve (see identityFor),
      // so a device already in a losing state recovers by itself.
      const who = await this.identityFor(stored.host, stored.remoteId);
      const client = this.build(stored.host, who.ip, CerebellumClient.restore(stored));
      await client.pair(who.remoteId);
      this.noteFor(who, client);
      this.persist(stored.host, client);
      this.client = client;
      this.host = stored.host;
      return client;
    })();
    this.connecting.catch(() => undefined).then(() => (this.connecting = undefined));
    return this.connecting;
  }

  private build(host: string, ip: string | undefined, paired?: ReturnType<typeof CerebellumClient.restore>) {
    return new CerebellumClient({
      host,
      http: nativeHttpTransport({ host }),
      udp: nativeUdpTransport({ host }),
      // Normally the LAN address (push updates are sent to the registered ip);
      // identityFor explains the exception.
      ip,
      paired,
    });
  }

  /** Ids this install has paired as, including ones stored before the list existed. */
  private knownIds(): string[] {
    const ids = new Set<string>();
    try {
      const list: unknown = JSON.parse(nativeStore.get(KNOWN_IDS_KEY) ?? "[]");
      if (Array.isArray(list)) for (const id of list) if (typeof id === "string") ids.add(id);
    } catch { /* unreadable: fall back to the two below */ }
    const mine = nativeStore.get(REMOTE_ID_KEY);
    if (mine) ids.add(mine);
    const stored = this.stored()?.remoteId;
    if (stored) ids.add(stored);
    return [...ids];
  }

  private persist(host: string, client: CerebellumClient) {
    nativeStore.set(PAIRING_KEY, JSON.stringify({ ...client.export(), host }));
    // Kept apart from the pairing so a reset cannot take it with it.
    const id = client.remoteId;
    if (id) {
      nativeStore.set(KNOWN_IDS_KEY, JSON.stringify([...new Set([...this.knownIds(), id])]));
      nativeStore.set(REMOTE_ID_KEY, id);
    }
  }

  // ---- lifecycle ----------------------------------------------------------

  async status(): Promise<StatusInfo> {
    const stored = this.stored();
    if (!stored) {
      return { connected: false, host: "", ip: "", version: APP_VERSION, paired: false };
    }
    try {
      const client = await this.ensureClient();
      return {
        connected: true, host: stored.host, ip: client.ip,
        version: APP_VERSION, paired: true, remoteId: client.remoteId,
        ...(this.addressNote ? { note: this.addressNote } : {}),
      };
    } catch {
      // Paired but unreachable: not connected, so the UI offers the picker.
      return { connected: false, host: stored.host, ip: "", version: APP_VERSION, paired: true };
    }
  }

  async discover(): Promise<FoundController[]> {
    try {
      const request = new TextEncoder().encode(searchRequest());
      const replies = await nativeDiscover(request, SDDP_ADDRESS, SDDP_PORT, 6000);
      let found: Controller[] = [];
      for (const reply of replies) {
        // Parsed here, not in Java, so the tested rules in discovery.ts apply.
        const c = parseAnnouncement(new TextDecoder("latin1").decode(reply.data), reply.from);
        if (c) found = mergeController(found, c);
      }
      return found;
    } catch {
      return [];
    }
  }

  /** The identity to pair as; the rules are in src/client/identity.ts. */
  private async identityFor(host: string, mine: string | undefined): Promise<IdentityChoice> {
    return chooseIdentity({
      table: await this.registeredRemotes(host),
      lanIp: nativeLocalIp() || undefined,
      mine,
      knownIds: this.knownIds(),
    });
  }

  private async registeredRemotes(host: string): Promise<RegisteredRemotes | undefined> {
    try {
      const res = await nativeHttp("GET", `http://${host}:3001${REGISTERED_REMOTES_PATH}`, {});
      return res.status === 200 ? parseRegisteredRemotes(new TextDecoder().decode(res.body)) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Why push is off, when another remote holds our address. */
  private addressNote?: string;

  private noteFor(who: IdentityChoice, client: CerebellumClient) {
    this.addressNote = addressHeldNote(who, nativeLocalIp() || undefined, client.ip);
  }

  async connect(host: string): Promise<void> {
    try {
      const who = await this.identityFor(host, nativeStore.get(REMOTE_ID_KEY) ?? undefined);
      const client = this.build(host, who.ip);
      await client.pair(who.remoteId);
      this.noteFor(who, client);
      this.persist(host, client);
      this.client = client;
      this.host = host;
    } catch (e) {
      throw asBackendError(e);
    }
  }

  /**
   * Forget the controller, keep the identity (as a hardware remote keeps its
   * id). Re-pairing therefore lands back in the same room.
   */
  async reset(): Promise<void> {
    nativeStore.remove(PAIRING_KEY);
    this.client = undefined;
    this.host = "";
  }

  // ---- the controller's own endpoints -------------------------------------

  private async call<T>(fn: (c: CerebellumClient) => Promise<T>): Promise<T> {
    const client = await this.ensureClient();
    try { return await fn(client); } catch (e) { throw asBackendError(e); }
  }

  gui() { return this.call((c) => c.guiXml()); }
  guidata() { return this.call((c) => c.guiDataXml()); }
  listback() { return this.call((c) => c.directoryListback()); }

  browse(q: BrowseQuery, _signal?: AbortSignal) {
    // No abort: the request is already in Java; app.ts drops stale answers.
    return this.call((c) => c.directoryBrowse(q));
  }

  async setupRoom(roomId: string) { await this.call((c) => c.setupRoom(roomId)); }

  async command(command: string, params: string[]) {
    await this.call((c) => c.sendCommand({ command, params }));
  }

  /** The controller's icon fonts, decoded in web/browserGlyphs.ts. */
  async glyphs() {
    const client = await this.ensureClient();
    void client;
    return loadGlyphsFromController(this.host);
  }

  // ---- pushes -------------------------------------------------------------

  subscribePush(handlers: PushHandlers): () => void {
    let stop: (() => void) | undefined;
    let cancelled = false;

    void (async () => {
      const client = await this.ensureClient().catch(() => undefined);
      if (!client || cancelled) return;
      const secret = client.export().sharedSecretHex;
      const key = Uint8Array.from((secret.match(/../g) ?? []).map((b) => parseInt(b, 16)));

      const off = await nativeUdpListen(CEREBELLUM_PUSH_PORT, (frame) => {
        void (async () => {
          try {
            const text = await inflate(frame.data);
            const update = parsePushUpdate(text, key);
            if (!update.verified) return;   // a wrong signature is not ours to act on
            if (update.reloadGui) handlers.reload(); else handlers.guidata(update.xml);
          } catch { /* a frame we cannot read is not worth tearing the channel down */ }
        })();
      }).catch((e: Error) => {
        // Binding 5002 can fail (port in use); report it.
        handlers.status?.(false, e.message);
        return undefined;
      });

      if (cancelled) off?.();
      else if (off) { stop = off; handlers.status?.(true); }
    })();

    return () => { cancelled = true; stop?.(); };
  }

  // ---- media --------------------------------------------------------------

  /**
   * Straight at the controller: an <img> is not subject to CORS. Built-in
   * assets resolve to "" (the controller does not have them).
   */
  mediaUrl(contentId: string): string {
    const plan = planMedia(contentId);
    if (plan.kind !== "controller" || !this.host) return "";
    return `http://${this.host}:3001${plan.path}`;
  }
}

/** Inflate a zlib-deflated push frame with DecompressionStream. */
async function inflate(bytes: Uint8Array): Promise<string> {
  // Copied into a plain ArrayBuffer to satisfy BlobPart's type.
  const buffer = bytes.slice().buffer as ArrayBuffer;
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Response(stream).text();
}
