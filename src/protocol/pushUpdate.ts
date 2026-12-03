// Push updates: state changes cerebellum sends to the remote as UDP datagrams,
// to the ip registered at pairing. A forced GUI reload
// (`<updateGui/><update priority="N"/>`) arrives here and nowhere else.
//
//   deflate( <xml> <RS> <nonce> <64-hex-signature> )
//
// The signature follows the nonce with NO separator, unlike a command frame;
// the signed span is everything before it.
//
// Pure: the caller inflates (zlib is platform-specific) and passes the text.

import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha256";
import { RS } from "./constants";

const enc = new TextEncoder();

/** 32-byte HMAC -> 64 hex chars. */
const SIGNATURE_HEX_LENGTH = 64;

function sigHex(key: Uint8Array, payload: string): string {
  const mac = hmac(sha256, key, enc.encode(payload));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface PushUpdate {
  /** The guidata fragment: `<update …>` or `<updateGui/><update …/>`. */
  xml: string;
  nonce: string;
  /** Did the HMAC match? Never act on an unverified update. */
  verified: boolean;
  /** The layout changed: refetch gui_xml rather than patching the old one. */
  reloadGui: boolean;
}

/**
 * Split and verify an inflated push datagram.
 *
 * Throws only on structural nonsense (too short to hold a signature); a bad
 * signature comes back as `verified: false` so the caller can count it rather
 * than treat it as a crash.
 */
export function parsePushUpdate(text: string, sharedSecret: Uint8Array): PushUpdate {
  if (text.length <= SIGNATURE_HEX_LENGTH) {
    throw new Error(`push update too short: ${text.length} chars`);
  }

  const signature = text.slice(-SIGNATURE_HEX_LENGTH);
  const signed = text.slice(0, -SIGNATURE_HEX_LENGTH);

  // `signed` is `<xml><RS><nonce>`; the nonce is whatever follows the LAST RS,
  // because the xml itself may contain separators.
  const cut = signed.lastIndexOf(RS);
  if (cut < 0) throw new Error("push update has no record separator before its nonce");

  const xml = signed.slice(0, cut);
  const nonce = signed.slice(cut + RS.length);

  const expected = sigHex(sharedSecret, signed);
  const verified = expected.toLowerCase() === signature.toLowerCase();

  return { xml, nonce, verified, reloadGui: /<updateGui\s*\/>/.test(xml) };
}

/** Build a datagram exactly as cerebellum does — used by the tests. */
export function buildPushUpdate(xml: string, nonce: string, sharedSecret: Uint8Array): string {
  const signed = `${xml}${RS}${nonce}`;
  return signed + sigHex(sharedSecret, signed);
}
