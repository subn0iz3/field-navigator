// Offline protocol core: X25519 pairing agrees with OpenSSL, @noble HMAC
// matches Node's, and UDP framing/signing is exact.

import { test } from "node:test";
import assert from "node:assert/strict";
import { REMOTE_ID_RE } from "../src/protocol/constants.ts";
import crypto from "node:crypto";
import { x25519 } from "@noble/curves/ed25519";

import { generateKeypair, deriveSharedSecret, buildPairingBody, generateRemoteId, encodePairingBody, PAIRING_CONTENT_TYPE, uniqueFrameIp, isDriverCompatibleRemoteId} from "../src/protocol/pairing.ts";
import { signRequest, verifyResponse } from "../src/protocol/httpSign.ts";
import { buildDatagram } from "../src/protocol/udpCommand.ts";
import { RS } from "../src/protocol/constants.ts";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

test("X25519 pairing: client and (simulated) controller agree, and match OpenSSL", () => {
  const client = generateKeypair();
  // Simulated controller: /key answers with its raw 32-byte public key.
  const serverPriv = x25519.utils.randomPrivateKey();
  const serverPub = x25519.getPublicKey(serverPriv);

  const clientShared = deriveSharedSecret(client.privateKey, serverPub);
  const serverShared = x25519.getSharedSecret(serverPriv, client.publicKey);
  assert.equal(hex(clientShared), hex(serverShared), "both sides derive same secret");

  // Cross-check against OpenSSL so we trust @noble end to end.
  const pkcs8 = (p: Uint8Array) =>
    crypto.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), Buffer.from(p)]), format: "der", type: "pkcs8" });
  const spki = (p: Uint8Array) =>
    crypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b656e032100", "hex"), Buffer.from(p)]), format: "der", type: "spki" });
  const openssl = crypto.diffieHellman({ privateKey: pkcs8(client.privateKey), publicKey: spki(serverPub) });
  assert.equal(hex(clientShared), openssl.toString("hex"), "matches OpenSSL X25519");
});

test("pairing body shape + remoteId regex", () => {
  const remoteId = generateRemoteId();
  assert.match(remoteId, /^[a-f0-9]+$/i);
  const body = buildPairingBody({ remoteId, keypair: generateKeypair(), ip: "192.0.2.50", mac: "AABBCCDDEEFF" });
  assert.match(body.pubkey, /^[0-9a-f]{64}$/); // 32-byte pubkey as hex
  assert.equal(body.ip, "192.0.2.50");
});

// The controller only accepts the pairing body urlencoded as text/plain; JSON
// or x-www-form-urlencoded gets an HTTP 500.
test("pairing body is urlencoded and sent as text/plain, not JSON", () => {
  assert.equal(PAIRING_CONTENT_TYPE, "text/plain");

  const keypair = generateKeypair();
  const id = { remoteId: generateRemoteId(), keypair, ip: "192.0.2.50", mac: "AABBCCDDEEFF" };
  const encoded = encodePairingBody(id);

  // Must be querystring-shaped, NOT JSON.
  assert.ok(!encoded.startsWith("{"), "body must not be JSON");
  const parsed = Object.fromEntries(new URLSearchParams(encoded));
  const fields = buildPairingBody(id);
  assert.deepEqual(parsed, { ...fields }, "urlencoded body round-trips to the field map");
  assert.match(parsed.pubkey, /^[0-9a-f]{64}$/);
  assert.equal(parsed.ip, "192.0.2.50");
});

// cerebellum resolves a UDP frame to the FIRST remote registered with the
// frame's ip field, so a shared ip gives every later remote SIGNATURE_MISMATCH.
// The frame ip must be unique per remote and stable.
test("uniqueFrameIp: deterministic, per-remote, non-routable", () => {
  const a = uniqueFrameIp("0123456789cd");
  assert.equal(a, uniqueFrameIp("0123456789cd"), "stable for a given remoteId");
  assert.notEqual(a, uniqueFrameIp("000FFF123456"), "differs across remoteIds");
  assert.match(a, /^198\.18\.\d{1,3}\.\d{1,3}$/, "in the RFC 2544 benchmark range (never a real device)");
  const octets = a.split(".").map(Number);
  assert.ok(octets.every((o) => o >= 0 && o <= 255), "valid octets");
});

test("request HMAC matches Node/OpenSSL over the exact payload", () => {
  const secret = crypto.randomBytes(32);
  const originalUrl = "/tr2/abc123/gui_xml";
  const method = "GET";
  const nonce = "0";
  const { Authorization, Nonce } = signRequest({ sharedSecret: secret, originalUrl, method, nonce });

  const expected = crypto.createHmac("sha256", secret)
    .update(originalUrl + method.toLowerCase() + "" + nonce).digest("hex").toUpperCase();
  assert.equal(Authorization, expected);
  assert.equal(Nonce, nonce);
});

test("response verifier accepts a correctly signed response", () => {
  const secret = crypto.randomBytes(32);
  const rawBody = "<update/>";
  const nonce = "0";
  const method = "GET";
  const originalUrl = "/tr2/abc123/guidata_xml";
  const statusCode = 200;
  const sig = crypto.createHmac("sha256", secret)
    .update(rawBody + nonce + method.toLowerCase() + originalUrl + String(statusCode)).digest("hex");
  assert.equal(verifyResponse({ sharedSecret: secret, rawBody, nonce, method, originalUrl, statusCode, signature: sig }), true);
  assert.equal(verifyResponse({ sharedSecret: secret, rawBody, nonce, method, originalUrl, statusCode, signature: "deadbeef" }), false);
});

test("UDP datagram framing: fields, trailing sig, and signed slice(0,-65)", () => {
  const secret = crypto.randomBytes(32);
  const ip = "192.0.2.50";
  const dgram = buildDatagram({ sharedSecret: secret, ip, command: "RoomCommand", params: ["OFF"], nonce: "0" });

  // Structure: ip RS command RS OFF RS nonce RS sig
  const parts = dgram.split(RS);
  assert.deepEqual(parts.slice(0, 4), [ip, "RoomCommand", "OFF", "0"]);
  const sig = parts[4];
  assert.match(sig, /^[0-9A-F]{64}$/); // 64 hex chars = "last 64 chars"

  // The HMAC covers everything before the final RS + signature.
  const signed = dgram.slice(0, -65);
  const expected = crypto.createHmac("sha256", secret).update(signed).digest("hex").toUpperCase();
  assert.equal(sig, expected);
  assert.equal(signed, [ip, "RoomCommand", "OFF", "0"].join(RS));
});

// Push updates only reach remotes whose id is 14-20 hex digits. A shorter id
// pairs and drives commands without complaint but never receives a push.
test("generated remote ids satisfy the driver's 14-20 hex rule", () => {
  for (let i = 0; i < 50; i++) {
    const id = generateRemoteId();
    assert.ok(isDriverCompatibleRemoteId(id), `${id} (${id.length} chars) rejected by the driver rule`);
    assert.match(id, REMOTE_ID_RE, "and still valid for cerebellum");
  }
});

test("the driver id rule matches the driver's own validation", () => {
  assert.equal(isDriverCompatibleRemoteId("0123456789ab"), false, "12 chars: too short");
  assert.equal(isDriverCompatibleRemoteId("a".repeat(13)), false);
  assert.equal(isDriverCompatibleRemoteId("a".repeat(14)), true, "14 is the lower bound");
  assert.equal(isDriverCompatibleRemoteId("a".repeat(20)), true, "20 is the upper bound");
  assert.equal(isDriverCompatibleRemoteId("a".repeat(21)), false);
  assert.equal(isDriverCompatibleRemoteId("g".repeat(16)), false, "non-hex");
});
