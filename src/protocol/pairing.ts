// X25519 pairing with cerebellum.
//
// `POST /tr2/:remoteId/key`: the body carries our public key
// (hex), ip, mac and version strings; the response body is the controller's
// public key as 32 RAW bytes. Standard RFC 7748 X25519 on both sides; the
// shared secret is the HMAC key for every later request and UDP command.

import { x25519 } from "@noble/curves/ed25519";
import { REMOTE_ID_RE } from "./constants";

export interface Keypair {
  /** 32-byte X25519 private scalar. */
  privateKey: Uint8Array;
  /** 32-byte X25519 public key. */
  publicKey: Uint8Array;
}

export interface PairingIdentity {
  /** Client-chosen hex id; cerebellum requires /^[a-f0-9]+$/i. */
  remoteId: string;
  keypair: Keypair;
  /** Our LAN IP as seen by the controller — echoed into the UDP command frames. */
  ip: string;
  /** A MAC-like serial string. */
  mac: string;
  appVersion?: string;
  recVersion?: string;
  blVersion?: string;
}

export interface PairedRemote extends PairingIdentity {
  /** 32-byte X25519 shared secret — the HMAC key for requests and UDP commands. */
  sharedSecret: Uint8Array;
}

const toHex = (b: Uint8Array) =>
  Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/**
 * Remote id length. cerebellum accepts any hex length, but a dealer entering
 * the id by hand in Composer is limited to 14-20 hex digits; we generate 16 so
 * the id is valid everywhere.
 */
export const REMOTE_ID_MIN_HEX = 14;
export const REMOTE_ID_MAX_HEX = 20;

/** 8 bytes -> 16 hex digits. */
export function generateRemoteId(bytes = 8): string {
  const b = x25519.utils.randomPrivateKey().slice(0, bytes);
  return toHex(b);
}

/** Is this id within the 14-20 hex digits manual entry accepts? */
export function isDriverCompatibleRemoteId(id: string): boolean {
  return id.length >= REMOTE_ID_MIN_HEX
    && id.length <= REMOTE_ID_MAX_HEX
    && /^[0-9a-fA-F]+$/.test(id);
}

export function generateKeypair(): Keypair {
  const privateKey = x25519.utils.randomPrivateKey();
  const publicKey = x25519.getPublicKey(privateKey);
  return { privateKey, publicKey };
}

/**
 * A per-remote unique, non-routable frame ip.
 *
 * cerebellum resolves a UDP frame to the FIRST remote whose registered ip
 * equals the frame's ip field (not the socket source). If several remotes share
 * an ip, only the first resolves; the others' frames fail signature checks.
 * But push updates are sent to this same ip, so a non-routable value silences
 * the push channel. Hence the bridge registers its LAN address by default and
 * uses this only for `--ip unique` (many virtual remotes on one host).
 * 198.18.0.0/15 is the RFC 2544 benchmarking range, never a real device.
 */
export function uniqueFrameIp(remoteId: string): string {
  let h = 0;
  for (const ch of remoteId) h = (h * 33 + ch.charCodeAt(0)) >>> 0;
  return `198.18.${(h >>> 8) & 0xff}.${h & 0xff}`;
}

/** Content-Type for the pairing POST. Must be text/plain; see encodePairingBody. */
export const PAIRING_CONTENT_TYPE = "text/plain";

/** The field map POSTed to /tr2/:remoteId/key (urlencoded by encodePairingBody). */
export function buildPairingBody(id: PairingIdentity) {
  if (!REMOTE_ID_RE.test(id.remoteId)) {
    throw new Error(`remoteId must match /^[a-f0-9]+$/i, got ${id.remoteId}`);
  }
  return {
    pubkey: toHex(id.keypair.publicKey), // sent as hex
    ip: id.ip,
    mac: id.mac,
    appversion: id.appVersion ?? "1.0.0",
    recversion: id.recVersion ?? "1.71.7",
    blversion: id.blVersion ?? "1.0.0",
  };
}

/**
 * The pairing body, urlencoded but sent as `text/plain`: the same body sent as
 * JSON or as application/x-www-form-urlencoded gets an HTTP 500.
 */
export function encodePairingBody(id: PairingIdentity): string {
  return new URLSearchParams(buildPairingBody(id)).toString();
}

/** Derive the shared secret from the 32 raw bytes cerebellum returns. */
export function deriveSharedSecret(
  privateKey: Uint8Array,
  controllerPublicKey: Uint8Array,
): Uint8Array {
  if (controllerPublicKey.length !== 32) {
    throw new Error(`controller pubkey must be 32 bytes, got ${controllerPublicKey.length}`);
  }
  return x25519.getSharedSecret(privateKey, controllerPublicKey);
}

/**
 * Transport-agnostic pairing. `post` performs the HTTP POST and returns the
 * raw 32-byte response body.
 */
export async function pair(
  id: PairingIdentity,
  post: (path: string, body: string, contentType: string) => Promise<Uint8Array>,
): Promise<PairedRemote> {
  const { pairingPath } = await import("./constants");
  const controllerPublicKey = await post(
    pairingPath(id.remoteId),
    encodePairingBody(id),
    PAIRING_CONTENT_TYPE,
  );
  const sharedSecret = deriveSharedSecret(id.keypair.privateKey, controllerPublicKey);
  return { ...id, sharedSecret };
}
