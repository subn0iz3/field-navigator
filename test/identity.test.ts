// Which id to pair as and which ip to register (src/client/identity.ts),
// shared by the bridge and the Android app.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chooseIdentity, winnerAt, parseRegisteredRemotes, knownIdsOf, pairingRecord, addressHeldNote,
} from "../src/client/identity.ts";
import { uniqueFrameIp } from "../src/protocol/pairing.ts";

const LAN = "198.18.0.9";

test("identity: the first remote registered at an ip is the one that wins", () => {
  const table = {
    "0123456789abcdef": { ip: "198.18.0.77" },
    "0123456789ab": { ip: LAN },
    "0123456789cd": { ip: LAN },
  };
  assert.equal(winnerAt(table, LAN), "0123456789ab");
  assert.equal(winnerAt(table, "198.18.0.1"), undefined);
});

test("identity: a free address is registered as is, keeping our id", () => {
  const choice = chooseIdentity({ table: {}, lanIp: LAN, mine: "aabbccddeeff", knownIds: ["aabbccddeeff"] });
  assert.deepEqual(choice, { remoteId: "aabbccddeeff", ip: LAN });
});

test("identity: a fresh install at a free address gets a new id at the LAN address", () => {
  const choice = chooseIdentity({ table: {}, lanIp: LAN, knownIds: [] });
  assert.deepEqual(choice, { remoteId: undefined, ip: LAN });
});

test("identity: our own id already winning the address is kept", () => {
  const table = { aabbccddeeff: { ip: LAN } };
  const choice = chooseIdentity({ table, lanIp: LAN, mine: "aabbccddeeff", knownIds: ["aabbccddeeff"] });
  assert.deepEqual(choice, { remoteId: "aabbccddeeff", ip: LAN });
});

test("identity: an earlier id of OURS holding the address is taken back", () => {
  const table = { "0123456789abcdef": { ip: LAN }, aabbccddeeff: { ip: LAN } };
  const choice = chooseIdentity({
    table, lanIp: LAN, mine: "aabbccddeeff", knownIds: ["0123456789abcdef", "aabbccddeeff"],
  });
  assert.deepEqual(choice, { remoteId: "0123456789abcdef", ip: LAN });
});

test("identity: someone else's id holding the address is never taken over", () => {
  // What a stale development pairing, or a hardware remote that held this
  // DHCP lease, looks like. Seen live: commands were silently dropped.
  const table = { "0123456789abcdef": { ip: LAN }, aabbccddeeff: { ip: LAN } };
  const choice = chooseIdentity({ table, lanIp: LAN, mine: "aabbccddeeff", knownIds: ["aabbccddeeff"] });
  assert.equal(choice.remoteId, "aabbccddeeff", "kept our id, and so the room binding");
  assert.equal(choice.ip, uniqueFrameIp("aabbccddeeff"), "a frame ip nobody else holds");
  assert.equal(choice.addressHeldBy, "0123456789abcdef");
});

test("identity: a fresh install behind someone else's registration lets the client derive its ip", () => {
  const choice = chooseIdentity({ table: { "0123456789abcdef": { ip: LAN } }, lanIp: LAN, knownIds: [] });
  assert.deepEqual(choice, { remoteId: undefined, ip: undefined, addressHeldBy: "0123456789abcdef" });
});

test("identity: without a table or an address, behave as before", () => {
  assert.deepEqual(chooseIdentity({ lanIp: LAN, mine: "aabbccddeeff", knownIds: [] }),
    { remoteId: "aabbccddeeff", ip: LAN });
  assert.deepEqual(chooseIdentity({ table: { x: { ip: LAN } }, mine: "aabbccddeeff", knownIds: [] }),
    { remoteId: "aabbccddeeff", ip: undefined });
});

test("identity: the table parser refuses what is not an object", () => {
  assert.deepEqual(parseRegisteredRemotes('{"a":{"ip":"198.18.0.9"}}'), { a: { ip: "198.18.0.9" } });
  assert.equal(parseRegisteredRemotes("[]"), undefined);
  assert.equal(parseRegisteredRemotes("null"), undefined);
  assert.equal(parseRegisteredRemotes("<html>"), undefined);
});

test("identity: the note names the holder, our address and the frame ip", () => {
  const note = addressHeldNote({ addressHeldBy: "0123456789abcdef" }, LAN, "198.18.54.142");
  assert.match(note!, /0123456789abcdef/);
  assert.match(note!, /198\.18\.0\.9/);
  assert.match(note!, /198\.18\.54\.142/);
  assert.equal(addressHeldNote({}, LAN, LAN), undefined);
});

// Item 2: the first pairing used to be saved without its controller, so the
// next start went back to discovery instead of "remembered".
test("pairing record: always carries the controller and every id used", () => {
  const exported = {
    remoteId: "aabbccddeeff", ip: LAN, mac: "021111111111",
    privateKeyHex: "11".repeat(32), publicKeyHex: "22".repeat(32), sharedSecretHex: "33".repeat(32),
  };
  const first = pairingRecord(exported, "198.18.0.20", []);
  assert.equal(first.host, "198.18.0.20", "a first pairing remembers its controller");
  assert.deepEqual(first.remoteIds, ["aabbccddeeff"]);

  const later = pairingRecord({ ...exported, remoteId: "0123456789ab" }, "198.18.0.20", knownIdsOf(first));
  assert.deepEqual(later.remoteIds, ["aabbccddeeff", "0123456789ab"], "earlier ids are kept, no duplicates");
});

test("pairing record: the ids survive a reset that drops the pairing itself", () => {
  assert.deepEqual(knownIdsOf({ remoteIds: ["aabbccddeeff"] }), ["aabbccddeeff"]);
  assert.deepEqual(knownIdsOf({ remoteId: "0123456789ab", remoteIds: ["aabbccddeeff", 7] }),
    ["aabbccddeeff", "0123456789ab"], "junk entries ignored, current id included");
  assert.deepEqual(knownIdsOf(undefined), []);
});
