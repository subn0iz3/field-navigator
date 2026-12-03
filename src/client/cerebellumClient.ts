// CerebellumClient: the whole remote, minus the UI. Pure protocol modules over
// injected transports, so the same class runs in the Node bridge and in the
// Android WebView.
//
//   const c = new CerebellumClient({ host, ip, http, udp })
//   await c.pair()              // persist c.export(), restore later
//   await c.guiXml()            // full layout
//   await c.guiDataXml()        // live values, patched in by element key
//   await c.sendCommand(cmd.roomCommand("OFF"))   // needs udp

import {
  generateKeypair,
  generateRemoteId,
  uniqueFrameIp,
  pair as doPair,
  type PairedRemote,
  type PairingIdentity,
} from "../protocol/pairing";
import { signRequest, verifyResponse } from "../protocol/httpSign";
import { buildDatagram } from "../protocol/udpCommand";
import {
  guiXmlPath,
  guiDataXmlPath,
  directoryBrowsePath,
  directoryListbackPath,
  pairingPath,
} from "../protocol/constants";
import type { HttpTransport, UdpTransport } from "../transport/types";

export interface CerebellumClientOptions {
  /** Controller address (HTTP on :3001, UDP on :3201). */
  host: string;
  /**
   * The ip registered at pairing and echoed in every UDP frame. Defaults to
   * uniqueFrameIp(), which resolves reliably but receives no push updates;
   * the bridge and the Android build pass the LAN address.
   */
  ip?: string;
  http: HttpTransport;
  /** Omit for a view-only client. */
  udp?: UdpTransport;
  /** Restore a previous pairing instead of pairing fresh. */
  paired?: PairedRemote;
  mac?: string;
  /** Send the Authorization hex in uppercase (default true). */
  upperHex?: boolean;
}

/** A pairing serialized for storage (IndexedDB / JSON file). Contains the secret. */
export interface StoredPairing {
  remoteId: string;
  ip: string;
  mac: string;
  privateKeyHex: string;
  publicKeyHex: string;
  sharedSecretHex: string;
}

const toHex = (b: Uint8Array) =>
  Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) =>
  new Uint8Array((h.match(/../g) ?? []).map((byte) => parseInt(byte, 16)));

export class CerebellumClient {
  readonly host: string;
  private readonly http: HttpTransport;
  private readonly udp?: UdpTransport;
  private readonly mac: string;
  private readonly upperHex: boolean;
  private paired?: PairedRemote;
  /** Explicit ip override; when undefined a fresh pairing derives one. */
  private readonly ipOverride?: string;
  private _ip: string;

  constructor(opts: CerebellumClientOptions) {
    this.host = opts.host;
    this.http = opts.http;
    this.udp = opts.udp;
    // Sent as the remote's mac at pairing; any stable string works.
    this.mac = opts.mac ?? "02" + toHex(crypto.getRandomValues(new Uint8Array(5)));
    this.upperHex = opts.upperHex ?? true;
    this.paired = opts.paired;
    this.ipOverride = opts.ip;
    // Restored pairings carry their own ip; otherwise it is finalized in pair().
    this._ip = opts.ip ?? opts.paired?.ip ?? "";
  }

  /** The ip registered at pairing and echoed in every UDP frame. */
  get ip(): string {
    return this._ip;
  }

  get isPaired(): boolean {
    return !!this.paired;
  }

  get remoteId(): string | undefined {
    return this.paired?.remoteId;
  }

  /**
   * X25519 handshake. cerebellum answers `POST /tr2/:id/key` with the
   * controller's 32 raw public-key bytes; the shared secret keys everything else.
   */
  async pair(remoteId = generateRemoteId()): Promise<PairedRemote> {
    // Default to a per-remote-unique ip so the controller resolves frames to us
    // regardless of what else is registered on this controller.
    this._ip = this.ipOverride ?? uniqueFrameIp(remoteId);
    const identity: PairingIdentity = {
      remoteId,
      keypair: generateKeypair(),
      ip: this._ip,
      mac: this.mac,
    };
    this.paired = await doPair(identity, async (path, body, contentType) => {
      const res = await this.http.request({
        method: "POST",
        path,
        headers: { "Content-Type": contentType },
        body,
      });
      if (res.status !== 200) {
        throw new Error(
          `pairing failed: HTTP ${res.status} ${res.text().slice(0, 200)}`,
        );
      }
      if (res.body.length !== 32) {
        throw new Error(
          `expected 32 raw pubkey bytes, got ${res.body.length}: ${res.text().slice(0, 120)}`,
        );
      }
      return res.body;
    });
    return this.paired;
  }

  /** Signed GET. Returns the raw text body; throws on non-2xx. */
  async get(path: string): Promise<string> {
    const res = await this.getRaw(path);
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`GET ${path} -> HTTP ${res.status}: ${res.text.slice(0, 300)}`);
    }
    return res.text;
  }

  /** Signed GET exposing status + response-signature verification (for bring-up). */
  async getRaw(path: string): Promise<{
    status: number;
    text: string;
    headers: Record<string, string>;
    /** undefined when the response carried no Authorization header. */
    signatureValid?: boolean;
  }> {
    const p = this.requirePaired();
    const nonce = "0";
    const headers = signRequest({
      sharedSecret: p.sharedSecret,
      originalUrl: path,
      method: "GET",
      nonce,
      upperHex: this.upperHex,
    });
    const res = await this.http.request({ method: "GET", path, headers });
    const text = res.text();
    const respSig = res.headers["authorization"];
    return {
      status: res.status,
      text,
      headers: res.headers,
      signatureValid: respSig
        ? verifyResponse({
            sharedSecret: p.sharedSecret,
            rawBody: text,
            nonce,
            method: "GET",
            originalUrl: path,
            statusCode: res.status,
            signature: respSig,
          })
        : undefined,
    };
  }

  /**
   * Signed POST. The signed payload includes the body, so an empty-bodied
   * POST signs `originalUrl + "post" + "" + nonce`.
   */
  async post(path: string, body = ""): Promise<{ status: number; text: string }> {
    const p = this.requirePaired();
    const headers = signRequest({
      sharedSecret: p.sharedSecret,
      originalUrl: path,
      method: "POST",
      body,
      nonce: "0",
      upperHex: this.upperHex,
    });
    const res = await this.http.request({ method: "POST", path, headers, body });
    return { status: res.status, text: res.text() };
  }

  /**
   * FTUE: bind this remote to a room so the controller builds a GUI for it.
   * Changes the controller's project.
   */
  async setupRoom(roomId: string | number): Promise<void> {
    const p = this.requirePaired();
    const path = `/tr2/${p.remoteId}/setup/${roomId}`;
    const res = await this.post(path);
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`setup room ${roomId} -> HTTP ${res.status}: ${res.text.slice(0, 200)}`);
    }
  }

  /** Full screen layout. Render once, then patch it from guiDataXml(). */
  guiXml(): Promise<string> {
    return this.get(guiXmlPath(this.requirePaired().remoteId));
  }

  /** Live values: <update><element key="..">value</element>…</update>. */
  guiDataXml(): Promise<string> {
    return this.get(guiDataXmlPath(this.requirePaired().remoteId));
  }

  directoryBrowse(args: {
    browseUri: string;
    offset?: number;
    limit?: number;
    mode?: string;
  }): Promise<string> {
    // browseUri goes on the wire unencoded: it carries its own query pairs
    // (`_watch&screen=0`), and percent-encoding it makes the controller return
    // an empty list.
    const q = [`browseUri=${args.browseUri}`];
    if (args.offset !== undefined) q.push(`offset=${encodeURIComponent(args.offset)}`);
    if (args.limit !== undefined) q.push(`limit=${encodeURIComponent(args.limit)}`);
    if (args.mode !== undefined) q.push(`mode=${encodeURIComponent(args.mode)}`);
    // The signature covers path+query exactly as sent.
    return this.get(`${directoryBrowsePath(this.requirePaired().remoteId)}?${q.join("&")}`);
  }

  directoryListback(): Promise<string> {
    return this.get(directoryListbackPath(this.requirePaired().remoteId));
  }

  /** Send a control command over UDP. Throws in a view-only (no-UDP) build. */
  async sendCommand(c: { command: string; params?: string[] }): Promise<void> {
    const p = this.requirePaired();
    if (!this.udp) {
      throw new Error(
        "no UDP transport: this build is view-only. Commands need the Node bridge or the Android app.",
      );
    }
    await this.udp.send(
      buildDatagram({
        sharedSecret: p.sharedSecret,
        ip: this.ip,
        command: c.command,
        params: c.params,
      }),
    );
  }

  /** The path a pairing POST would go to (bring-up diagnostics). */
  pairingUrl(remoteId: string): string {
    return pairingPath(remoteId);
  }

  export(): StoredPairing {
    const p = this.requirePaired();
    return {
      remoteId: p.remoteId,
      ip: p.ip,
      mac: p.mac,
      privateKeyHex: toHex(p.keypair.privateKey),
      publicKeyHex: toHex(p.keypair.publicKey),
      sharedSecretHex: toHex(p.sharedSecret),
    };
  }

  static restore(s: StoredPairing): PairedRemote {
    return {
      remoteId: s.remoteId,
      ip: s.ip,
      mac: s.mac,
      keypair: {
        privateKey: fromHex(s.privateKeyHex),
        publicKey: fromHex(s.publicKeyHex),
      },
      sharedSecret: fromHex(s.sharedSecretHex),
    };
  }

  private requirePaired(): PairedRemote {
    if (!this.paired) throw new Error("not paired — call pair() first");
    return this.paired;
  }
}
