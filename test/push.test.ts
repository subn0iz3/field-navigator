// Push update parsing: inflate, split off the nonce and signature, verify.

import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync, inflateSync } from "node:zlib";

import { parsePushUpdate, buildPushUpdate } from "../src/protocol/pushUpdate.ts";
import { RS } from "../src/protocol/constants.ts";

const SECRET = new Uint8Array(32).map((_, i) => (i * 7 + 3) & 0xff);
const OTHER = new Uint8Array(32).map((_, i) => (i * 11 + 1) & 0xff);

test("round-trips a signed update", () => {
  const xml = `<update priority="2"><element key="volume">42</element></update>`;
  const p = parsePushUpdate(buildPushUpdate(xml, "0", SECRET), SECRET);
  assert.equal(p.xml, xml);
  assert.equal(p.nonce, "0");
  assert.equal(p.verified, true);
  assert.equal(p.reloadGui, false);
});

// The signature follows the nonce directly, unlike a command frame which has
// <RS> before it. One extra byte in the signed span breaks every verification.
test("the signature follows the nonce with NO separator", () => {
  const wire = buildPushUpdate("<update/>", "7", SECRET);
  assert.equal(wire.slice(-64).length, 64);
  assert.equal(wire.slice(0, -64), `<update/>${RS}7`, "signed span is xml + RS + nonce, nothing more");
  assert.ok(!wire.slice(0, -64).endsWith(RS), "no trailing separator before the signature");
});

test("a wrong key is reported, not thrown", () => {
  const p = parsePushUpdate(buildPushUpdate("<update/>", "0", SECRET), OTHER);
  assert.equal(p.verified, false);
  assert.equal(p.xml, "<update/>", "still parsed, so the caller can count it");
});

test("a tampered payload fails verification", () => {
  const wire = buildPushUpdate(`<update><element key="volume">1</element></update>`, "0", SECRET);
  const tampered = wire.replace(">1<", ">9<");
  assert.equal(parsePushUpdate(tampered, SECRET).verified, false);
});

// The GUI reload exists only on the push channel; polling never sees it.
test("the GUI reload marker is recognised", () => {
  const p = parsePushUpdate(buildPushUpdate(`<updateGui/><update priority="9"/>`, "0", SECRET), SECRET);
  assert.equal(p.reloadGui, true);
  assert.equal(p.verified, true);
});

test("a normal update does not claim a reload", () => {
  assert.equal(parsePushUpdate(buildPushUpdate("<update/>", "0", SECRET), SECRET).reloadGui, false);
});

// The xml can legitimately contain RS, so the nonce must be taken from the LAST
// separator rather than the first.
test("xml containing a separator still splits correctly", () => {
  const xml = `<update><element key="cmd">RoomCommand${RS}POWER${RS}press</element></update>`;
  const p = parsePushUpdate(buildPushUpdate(xml, "123", SECRET), SECRET);
  assert.equal(p.xml, xml);
  assert.equal(p.nonce, "123");
  assert.equal(p.verified, true);
});

test("structurally impossible input throws", () => {
  assert.throws(() => parsePushUpdate("short", SECRET), /too short/);
  assert.throws(() => parsePushUpdate("x".repeat(80), SECRET), /record separator/);
});

// The transport deflates; this is the caller's half of the contract.
test("survives the deflate/inflate the transport applies", () => {
  const xml = `<update priority="1"><element key="playerPrimaryText">Hello</element></update>`;
  const wire = buildPushUpdate(xml, "0", SECRET);
  const round = inflateSync(deflateSync(Buffer.from(wire, "utf8"))).toString("utf8");
  const p = parsePushUpdate(round, SECRET);
  assert.equal(p.verified, true);
  assert.equal(p.xml, xml);
});
