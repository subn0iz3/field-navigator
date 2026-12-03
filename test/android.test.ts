// The Android path, exercised without Android: all protocol logic is the shared
// TypeScript, so a fake `FieldNavNative` drives it. Not covered: the Java itself
// (sockets, multicast lock, SharedPreferences persistence).
//
// nativeBridge reads `FieldNavNative` off the global at load, so the fake is
// installed before a dynamic import.

import test from "node:test";
import assert from "node:assert/strict";
import { x25519 } from "@noble/curves/ed25519";

const SEARCH_REPLY = [
  "HTTP/1.1 200 OK",
  "CACHE-CONTROL: max-age=1800",
  "ST: c4:director",
  "USN: uuid:ca10-000FFF123456::c4:director",
  "SERVER: Control4/1.0",
  "", "",
].join("\r\n");

/** A stand-in for the Java side: sockets replaced by canned answers. */
function fakeNative() {
  const store = new Map<string, string>();
  const sent: { host: string; port: number; text: string }[] = [];
  const requests: { method: string; url: string }[] = [];
  let onPush: ((base64: string, from: string) => void) | undefined;

  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  const settle = (id: string, value: unknown) =>
    queueMicrotask(() => (globalThis as any).__fieldnav.settle(JSON.stringify({ id, value })));
  // Bodies are collected via takeBody, as on the Java side.
  const bodies = new Map<string, string>();
  // The controller's registered remotes; insertion order is lookup order.
  let registered: Record<string, { ip: string }> = {};
  let localIp = "198.18.0.9";
  const answer = (id: string, status: number, body = "") => {
    bodies.set(id, body);
    settle(id, { status, headers: {} });
  };

  const native = {
    load: (k: string) => store.get(k) ?? null,
    save: (k: string, v: string) => void store.set(k, v),
    remove: (k: string) => void store.delete(k),
    localIp: () => localIp,

    http(id: string, method: string, url: string, _headers: string, _body: string) {
      requests.push({ method, url });
      if (url.includes("/key")) {
        // The controller answers pairing with 32 raw public-key bytes.
        const pub = x25519.getPublicKey(new Uint8Array(32).fill(7));
        return answer(id, 200, b64(pub));
      }
      if (url.includes("gui_xml")) {
        const xml = '<doc><keypadMapping/><screen id="0" type="Custom"/></doc>';
        return answer(id, 200, Buffer.from(xml).toString("base64"));
      }
      if (url.includes("guidata_xml")) {
        return answer(id, 401, Buffer.from("nope").toString("base64"));
      }
      if (url.includes("registeredRemotes")) {
        return answer(id, 200, Buffer.from(JSON.stringify(registered)).toString("base64"));
      }
      return answer(id, 404);
    },

    udpSend(id: string, host: string, port: number, dataBase64: string) {
      sent.push({ host, port, text: Buffer.from(dataBase64, "base64").toString("latin1") });
      settle(id, {});
    },

    udpListen(id: string, _port: number) {
      onPush = (data, from) =>
        (globalThis as any).__fieldnav.emit(JSON.stringify({ event: "push", value: { from, data } }));
      settle(id, {});
    },
    udpStopListening() { onPush = undefined; },
    takeBody(id: string) { const b = bodies.get(id) ?? ""; bodies.delete(id); return b; },

    discover(id: string, _req: string, _group: string, _port: number, _timeout: number) {
      settle(id, {
        replies: [
          { from: "198.18.0.20", data: Buffer.from(SEARCH_REPLY).toString("base64") },
          // Our own multicast echoing back, which must not become a controller.
          { from: "198.18.0.9", data: Buffer.from("M-SEARCH * HTTP/1.1\r\n\r\n").toString("base64") },
        ],
      });
    },
  };

  return {
    native, store, sent, requests, push: () => onPush,
    setRegistered: (t: Record<string, { ip: string }>) => { registered = t; },
    setLocalIp: (ip: string) => { localIp = ip; },
    pairedAs: () => /\/tr2\/([0-9a-f]+)\/key/.exec(
      requests.find((r) => r.url.includes("/key"))?.url ?? "")?.[1],
  };
}

async function loadBackend(fake: ReturnType<typeof fakeNative>) {
  (globalThis as any).FieldNavNative = fake.native;
  const { DirectBackend } = await import("../web/directBackend.ts");
  return new DirectBackend();
}

test("android: no pairing yet means the UI offers the picker", async () => {
  const fake = fakeNative();
  const backend = await loadBackend(fake);
  const status = await backend.status();
  assert.equal(status.connected, false);
  assert.equal(status.paired, false, "nothing stored, so nothing to re-register");
});

test("android: pairing goes through the native transport and is persisted", async () => {
  const fake = fakeNative();
  const backend = await loadBackend(fake);

  await backend.connect("198.18.0.20");

  const keyCall = fake.requests.find((r) => r.url.includes("/key"));
  assert.ok(keyCall, "pairing reached the native HTTP transport");
  assert.equal(keyCall!.method, "POST");
  assert.match(keyCall!.url, /^http:\/\/198\.18\.0\.20:3001\/tr2\/[0-9a-f]+\/key$/,
    "addressed to the controller, port and path included");

  const stored = JSON.parse(fake.store.get("pairing")!);
  assert.equal(stored.host, "198.18.0.20", "the controller is remembered with the identity");
  assert.match(stored.sharedSecretHex, /^[0-9a-f]{64}$/, "and the secret it will sign with");
  assert.equal(stored.ip, "198.18.0.9", "registered under the address the phone can be reached at");
});

// cerebellum resolves a frame to the FIRST remote registered with its ip field.
// A fresh pairing from an already-registered address can never win (HTTP works,
// every command is dropped). Pairing as an id RE-KEYS it, though, so an id is
// only taken over when this install has used it before.
test("android: pairing takes back an id of our own registered at this address", async () => {
  const fake = fakeNative();
  fake.setRegistered({
    "0123456789abcdef": { ip: "198.18.0.9" },   // us, earliest -- the one that wins
    "0123456789ab": { ip: "198.18.0.9" },       // us, from a later pairing
    "0123456789cd": { ip: "198.18.0.77" },      // somebody else
  });
  fake.store.set("remoteIds", JSON.stringify(["0123456789abcdef", "0123456789ab"]));
  fake.store.set("remoteId", "0123456789ab");
  const backend = await loadBackend(fake);

  await backend.connect("198.18.0.20");

  assert.equal(fake.pairedAs(), "0123456789abcdef",
    "took over the registration that WINS, not merely one that exists");
  assert.equal(fake.store.get("remoteId"), "0123456789abcdef",
    "and kept it, so the next launch does not go looking again");
  assert.equal((await backend.status()).ip, "198.18.0.9", "at the LAN address, so pushes arrive");
});

// The id at our address may be a hardware remote that held this DHCP lease
// before us. Pairing as it would rotate its key and cut it off.
test("android: an id registered at this address that is not ours is left alone", async () => {
  const fake = fakeNative();
  fake.setRegistered({ "0123456789abcdef": { ip: "198.18.0.9" } });
  const backend = await loadBackend(fake);

  // No stored id: a fresh install.
  await backend.connect("198.18.0.20");

  const id = fake.pairedAs()!;
  assert.notEqual(id, "0123456789abcdef", "paired as a new id, not the stranger's");
  assert.ok(!fake.requests.some((r) => r.url.includes("/tr2/0123456789abcdef/")),
    "and nothing was ever sent in the stranger's name");
  const status = await backend.status();
  assert.match(status.ip, /^198\.18\./, "a frame ip of our own, so commands still resolve");
  assert.notEqual(status.ip, "198.18.0.9", "rather than the address the stranger owns");
});

test("android: a device with its own id keeps it, and a reset does not take it", async () => {
  const fake = fakeNative();
  fake.setRegistered({ "0123456789cd": { ip: "198.18.0.9" } });
  fake.store.set("remoteId", "aabbccddeeff");
  const backend = await loadBackend(fake);

  await backend.connect("198.18.0.20");
  assert.equal(fake.pairedAs(), "aabbccddeeff",
    "our own identity beats anything else registered at the address");

  await backend.reset();
  assert.equal(fake.store.get("pairing"), undefined, "the controller is forgotten");
  assert.equal(fake.store.get("remoteId"), "aabbccddeeff",
    "the identity is not -- a real remote keeps its id in flash for life");
});

// A controller restart and a new address are both survived by keeping the id
// and re-registering, as a real remote does.
test("android: a controller restart does not cost the identity or the room", async () => {
  const fake = fakeNative();
  fake.store.set("remoteId", "aabbccddeeff");
  fake.store.set("pairing", JSON.stringify({
    host: "198.18.0.20", remoteId: "aabbccddeeff", ip: "198.18.0.9", mac: "021111111111",
    privateKeyHex: "11".repeat(32), publicKeyHex: "22".repeat(32), sharedSecretHex: "33".repeat(32),
  }));
  // Registrations are not persisted, so a restart empties the table.
  fake.setRegistered({});
  const backend = await loadBackend(fake);

  const status = await backend.status();

  assert.equal(status.remoteId, "aabbccddeeff",
    "re-registered as ourselves: nothing owns the address, so nothing to adopt");
  assert.equal(status.connected, true);
  // The room binding is keyed by remote id, so no setup to redo.
});

test("android: a new address does not cost the identity or the room", async () => {
  const fake = fakeNative();
  fake.store.set("remoteId", "aabbccddeeff");
  fake.store.set("pairing", JSON.stringify({
    host: "198.18.0.20", remoteId: "aabbccddeeff", ip: "198.18.0.9", mac: "021111111111",
    privateKeyHex: "11".repeat(32), publicKeyHex: "22".repeat(32), sharedSecretHex: "33".repeat(32),
  }));
  // We are still registered, at the address we used to have.
  fake.setRegistered({ "aabbccddeeff": { ip: "198.18.0.9" } });
  // DHCP moved us.
  fake.setLocalIp("198.18.0.55");
  const backend = await loadBackend(fake);

  const status = await backend.status();

  assert.equal(status.remoteId, "aabbccddeeff",
    "kept our id: the registration is keyed by ID, so re-registering just moves its ip");
  assert.equal(status.ip, "198.18.0.55", "and re-registered at the address we are actually on");
});

// A device already paired under an id that loses the lookup recovers on its
// own -- by taking back an earlier id of its own.
test("android: a stored identity that cannot win is replaced by our earlier one", async () => {
  const fake = fakeNative();
  fake.setRegistered({ "0123456789abcdef": { ip: "198.18.0.9" } });
  fake.store.set("remoteIds", JSON.stringify(["0123456789abcdef"]));
  fake.store.set("pairing", JSON.stringify({
    host: "198.18.0.20", remoteId: "000fff123456", ip: "198.18.0.9", mac: "021111111111",
    privateKeyHex: "11".repeat(32), publicKeyHex: "22".repeat(32), sharedSecretHex: "33".repeat(32),
  }));
  const backend = await loadBackend(fake);

  const status = await backend.status();

  assert.equal(status.remoteId, "0123456789abcdef",
    "re-registered as the id the controller will resolve our frames to");
  assert.equal(JSON.parse(fake.store.get("pairing")!).remoteId, "0123456789abcdef",
    "and remembered, so it settles rather than flapping");
});

// ...but never by taking a stranger's.
test("android: a stored identity that loses to a stranger keeps its id and moves its frame ip", async () => {
  const fake = fakeNative();
  fake.setRegistered({ "0123456789abcdef": { ip: "198.18.0.9" } });
  fake.store.set("pairing", JSON.stringify({
    host: "198.18.0.20", remoteId: "000fff123456", ip: "198.18.0.9", mac: "021111111111",
    privateKeyHex: "11".repeat(32), publicKeyHex: "22".repeat(32), sharedSecretHex: "33".repeat(32),
  }));
  const backend = await loadBackend(fake);

  const status = await backend.status();

  assert.equal(status.remoteId, "000fff123456", "kept our own id (and so the room binding)");
  assert.equal(fake.pairedAs(), "000fff123456");
  assert.match(status.ip, /^198\.18\./);
  assert.notEqual(status.ip, "198.18.0.9", "registered a frame ip nobody else holds");
  assert.equal(JSON.parse(fake.store.get("pairing")!).ip, status.ip, "and remembered it");
});

test("android: a command becomes a signed datagram on the command port", async () => {
  const fake = fakeNative();
  const backend = await loadBackend(fake);
  await backend.connect("198.18.0.20");

  await backend.command("RoomCommand", ["MUTE", "press"]);

  assert.equal(fake.sent.length, 1, "one datagram");
  assert.equal(fake.sent[0].host, "198.18.0.20");
  assert.equal(fake.sent[0].port, 3201, "the command port, not the push port");
  assert.match(fake.sent[0].text, /RoomCommandMUTEpress/, "RS-separated, as the wire wants");
  assert.match(fake.sent[0].text, /^198\.18\.0\.9\u001e/,
    "led by the frame ip -- cerebellum resolves a remote by that field, not the packet source");
  // cerebellum signs in upper-case hex; a lower-case signature does not match.
  assert.match(fake.sent[0].text, /\u001e[0-9A-F]{64}$/, "and signed");
});

test("android: discovery parses replies and ignores our own search", async () => {
  const fake = fakeNative();
  const backend = await loadBackend(fake);
  const found = await backend.discover();
  assert.equal(found.length, 1, "the echo of our own M-SEARCH is not a controller");
  assert.equal(found[0].host, "198.18.0.20", "host comes from the datagram source");
});

test("android: a rejected pairing keeps its status for the UI to report", async () => {
  const fake = fakeNative();
  const backend = await loadBackend(fake);
  await backend.connect("198.18.0.20");

  // The fake answers guidata_xml with 401 (identity no longer accepted).
  await assert.rejects(backend.guidata(), (e: Error & { status?: number }) => {
    assert.equal(e.status, 401, "the status survives the abstraction");
    return true;
  });
});

test("android: media points straight at the controller, built-in assets at nothing", async () => {
  const fake = fakeNative();
  const backend = await loadBackend(fake);
  await backend.connect("198.18.0.20");

  const url = backend.mediaUrl("v1/imagecache/getlazyresized/lz4/88/88/http%3A%2F%2Fx%2Fy.png");
  assert.match(url, /^http:\/\/198\.18\.0\.20:3001\/v1\/imagecache\//, "absolute, no bridge");
  assert.ok(!/lz4/.test(url), "and still asks for a format a browser can draw");

  assert.equal(backend.mediaUrl("wifiIcon.png"), "",
    "built-in images ship with the hardware remote, not with this app");
});
