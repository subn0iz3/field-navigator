// HMAC-SHA256 signing for every cerebellum HTTP request except /key. The key
// is the raw 32-byte X25519 shared secret.
//
//   request  signed payload = originalUrl + method.toLowerCase() + body + nonce
//            headers:  Authorization: <HEX>   Nonce: <nonce>
//   response signed payload = rawBody + nonce + method.toLowerCase() + originalUrl + statusCode
//
// `originalUrl` is the path-with-query exactly as sent, e.g. "/tr2/<id>/gui_xml".
// The Authorization hex defaults to uppercase (`upperHex` toggles it); the
// response check is case-insensitive.

import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha256";
import { DEFAULT_NONCE } from "./constants";

const enc = new TextEncoder();

function hmacHex(key: Uint8Array, payload: string, upper = true): string {
  const mac = hmac(sha256, key, enc.encode(payload));
  const hex = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return upper ? hex.toUpperCase() : hex;
}

export interface SignedHeaders {
  Authorization: string;
  Nonce: string;
  /** Index signature so these drop straight into a headers record. */
  [header: string]: string;
}

export interface SignRequestArgs {
  sharedSecret: Uint8Array;
  /** Path + query as the server sees it, e.g. "/tr2/<id>/gui_xml". */
  originalUrl: string;
  method: string;
  /** Raw request body string ("" for GET). */
  body?: string;
  nonce?: string;
  upperHex?: boolean;
}

export function signRequest(args: SignRequestArgs): SignedHeaders {
  const nonce = args.nonce ?? DEFAULT_NONCE;
  const body = args.body ?? "";
  const payload = args.originalUrl + args.method.toLowerCase() + body + nonce;
  return {
    Authorization: hmacHex(args.sharedSecret, payload, args.upperHex ?? true),
    Nonce: nonce,
  };
}

export interface VerifyResponseArgs {
  sharedSecret: Uint8Array;
  rawBody: string;
  nonce: string;
  method: string;
  originalUrl: string;
  statusCode: number | string;
  /** The Authorization value from the response headers. */
  signature: string;
}

/** Verify cerebellum's response signature, when it sends one. */
export function verifyResponse(args: VerifyResponseArgs): boolean {
  const payload =
    args.rawBody +
    args.nonce +
    args.method.toLowerCase() +
    args.originalUrl +
    String(args.statusCode);
  const expected = hmacHex(args.sharedSecret, payload, true).toLowerCase();
  return expected === args.signature.toLowerCase();
}
