// SSDP controller discovery.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  searchRequest, parseAnnouncement, mergeController,
  SDDP_ADDRESS, SDDP_PORT, SDDP_SEARCH_TARGET,
} from "../src/protocol/discovery.ts";

// The same search a hardware remote sends, so whatever answers it answers us.
test("the search is the one the hardware sends", () => {
  const req = searchRequest();
  assert.match(req, /^M-SEARCH \* HTTP\/1\.1\r\n/);
  assert.match(req, /\r\nHOST: 239\.255\.255\.250:1900\r\n/);
  assert.match(req, /\r\nMAN: "ssdp:discover"\r\n/);
  assert.match(req, /\r\nMX: 5\r\n/);
  assert.match(req, /\r\nST: c4:director\r\n/);
  assert.ok(req.endsWith("\r\n\r\n"), "a blank line ends the request");
  assert.equal(`${SDDP_ADDRESS}:${SDDP_PORT}`, "239.255.255.250:1900");
});

// A controller's unprompted announcement.
const ALIVE = [
  "NOTIFY * HTTP/1.1",
  "Host: 239.255.255.250:1900",
  "NTS: ssdp:alive",
  "ST: c4:director",
  "USN: c4:director:ca10-000FFF123456",
  'CACHE-CONTROL: max-age = 5000, no-cache="Ext"',
].join("\r\n");

test("an alive announcement is a controller", () => {
  assert.deepEqual(parseAnnouncement(ALIVE, "192.0.2.10"),
    { host: "192.0.2.10", name: "ca10-000FFF123456" });
});

test("a search reply is a controller too", () => {
  const reply = ["HTTP/1.1 200 OK", "ST: c4:director", "USN: c4:director:ca10-000FFF123456"].join("\r\n");
  assert.deepEqual(parseAnnouncement(reply, "192.0.2.11"),
    { host: "192.0.2.11", name: "ca10-000FFF123456" });
});

test("NT is accepted where ST is absent", () => {
  const nt = ["NOTIFY * HTTP/1.1", "NT: c4:director", "USN: c4:director:x"].join("\r\n");
  assert.equal(parseAnnouncement(nt, "192.0.2.12")?.host, "192.0.2.12");
});

test("anything that is not a director is ignored", () => {
  for (const t of [
    ["NOTIFY * HTTP/1.1", "ST: upnp:rootdevice", "USN: uuid:1234"].join("\r\n"),
    ["M-SEARCH * HTTP/1.1", "MAN: \"ssdp:discover\""].join("\r\n"),
    "garbage",
    "",
  ]) assert.equal(parseAnnouncement(t, "192.0.2.13"), null);
});

// A controller shutting down must not appear in the list.
test("byebye is not an arrival", () => {
  const bye = ["NOTIFY * HTTP/1.1", "NTS: ssdp:byebye", "ST: c4:director", "USN: c4:director:x"].join("\r\n");
  assert.equal(parseAnnouncement(bye, "192.0.2.14"), null);
});

// The address we will pair against comes from the packet's source, never from a
// header: LOCATION and USN are attacker-controlled text on a shared network.
test("the address is the datagram's source, not a claimed one", () => {
  const spoof = ["NOTIFY * HTTP/1.1", "ST: c4:director", "USN: c4:director:evil",
                 "LOCATION: http://198.51.100.9/", "Host: 203.0.113.4"].join("\r\n");
  assert.equal(parseAnnouncement(spoof, "192.0.2.15")?.host, "192.0.2.15");
  assert.equal(parseAnnouncement(ALIVE, "not-an-ip"), null, "a bad source is refused");
});

// We hear our own search, which carries `ST: c4:director` like a real
// announcement; it must not list this machine as a controller.
test("our own search is not a controller", () => {
  assert.equal(parseAnnouncement(searchRequest(), "192.0.2.99"), null);
});

test("repeat sightings do not duplicate a controller", () => {
  let list = mergeController([], { host: "192.0.2.10" });
  list = mergeController(list, { host: "192.0.2.10", name: "ca10-000FFF123456" });
  list = mergeController(list, { host: "192.0.2.11", name: "other" });
  assert.equal(list.length, 2);
  assert.equal(list[0].name, "ca10-000FFF123456", "a later name fills in");
});
