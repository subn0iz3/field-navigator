// Directory navigation events, using the params a controller emits: the
// favourites, a nested source list, and the list's back button.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  parseListNav, pickEvents, parseFtueSetup, isLocalListCommand,
  splitScreenHint, withScreenHint,
} from "../src/gui/listNav.ts";
import type { GuiEvent } from "../src/gui/guiModel.ts";

const ev = (callback: string, ...params: string[]): GuiEvent => ({ type: "onClick", callback, params });

const BROWSE = "/tr2/0123456789ab/directory/browse";

// The Watch favourite on the main screen.
test("a favourite browses its identifier, not the endpoint path", () => {
  const nav = parseListNav(ev("ChangeScreen", "LIST", "1", BROWSE, "_watch&screen=0"));
  assert.deepEqual(nav, { kind: "push", browseUri: "_watch&screen=0" });
});

// A nested row: params[1] is a transition name, not a numeric direction.
test("a nested row pushes, even though params[1] is a transition name", () => {
  const nav = parseListNav(ev("ChangeScreen", "LIST", "SLIDE_RIGHT", BROWSE, "2"));
  assert.deepEqual(nav, { kind: "push", browseUri: "2" });
});

// Back carries -1 and an empty identifier.
test("the back button pops", () => {
  assert.deepEqual(parseListNav(ev("ChangeScreen", "LIST", "-1", BROWSE, "")), { kind: "pop" });
  assert.deepEqual(parseListNav(ev("ChangeScreen", "LIST", "-1", BROWSE)), { kind: "pop" });
});

test("a leftward transition also pops", () => {
  assert.deepEqual(parseListNav(ev("ChangeScreen", "LIST", "SLIDE_LEFT", BROWSE, "")), { kind: "pop" });
});

// Forward with nothing to browse is a pop, not a browse of the endpoint path.
test("a forward navigation with an empty identifier is not a browse", () => {
  assert.deepEqual(parseListNav(ev("ChangeScreen", "LIST", "1", BROWSE, "")), { kind: "pop" });
});

test("non-LIST screen changes are not list navigation", () => {
  assert.equal(parseListNav(ev("ChangeScreen", "mediaPlayer-100", "NONE")), null);
  assert.equal(parseListNav(ev("TriggerAction", "ListAction\x1eclick\x1e7")), null);
  assert.equal(parseListNav(ev("ShowPopup", "RoomOffPopup")), null);
});

// A source row's onClicks must ALL fire, in order: ListAction selects,
// UpdateGuiData sets a label, ChangeScreen navigates.
test("every onClick fires, in document order", () => {
  const events: GuiEvent[] = [
    ev("TriggerAction", "ListAction\x1eclick\x1e1"),
    ev("TriggerAction", "UpdateGuiData\x1emediaplayer_device_name\x1eStreaming Box"),
    ev("ChangeScreen", "mediaPlayer-100", "NONE"),
  ];
  assert.deepEqual(pickEvents(events), events);
});

// The RoomOffPopup "TURN OFF" button.
test("the room-off button's three clicks all fire", () => {
  const events: GuiEvent[] = [
    ev("ChangeScreen", "0", "0"),
    ev("HidePopup"),
    ev("TriggerAction", "TriggerPopupAction\x1eRoomOffPopup", ""),
  ];
  assert.equal(pickEvents(events).length, 3);
  assert.equal(pickEvents(events)[2].callback, "TriggerAction");
});

test("with no onClick, fall back to a single press", () => {
  const press: GuiEvent = { type: "onPress", callback: "TriggerAction", params: ["RoomCommand\x1eUP\x1epress"] };
  const release: GuiEvent = { type: "onRelease", callback: "TriggerAction", params: ["RoomCommand\x1eUP\x1erelease"] };
  assert.deepEqual(pickEvents([press, release]), [press], "press only — release is the hardware's job");
});

test("no events yields nothing to fire", () => {
  assert.deepEqual(pickEvents([]), []);
});

// FTUE room picker: each row's only action is
// `FTUEInteraction(/tr2/<remoteId>/setup/<roomId>)`.
test("a room row is recognised as an FTUE room binding", () => {
  const ev = { type: "onClick", callback: "FTUEInteraction", params: ["/tr2/0123456789ab/setup/18"] };
  assert.deepEqual(parseFtueSetup(ev), { path: "/tr2/0123456789ab/setup/18", roomId: "18" });
});

test("FTUE params that are not a setup path are refused", () => {
  // Bare verbs belong to the remote's local setup wizard, not room binding.
  for (const p of ["back", "enter", "repeat", "-1", "", "/tr2/abc/directory/browse"]) {
    assert.equal(parseFtueSetup({ type: "onClick", callback: "FTUEInteraction", params: [p] }), null, p);
  }
  assert.equal(parseFtueSetup({ type: "onClick", callback: "TriggerAction", params: ["/tr2/a/setup/1"] }), null);
});

// ReloadList (e.g. on the "Try again now" row shown while the system updates)
// and ListExit are handled client-side; the controller ignores them over UDP.
test("client-side list commands are not sent over UDP", () => {
  assert.equal(isLocalListCommand("ReloadList"), true);
  assert.equal(isLocalListCommand("ListExit"), true);
  assert.equal(isLocalListCommand("ListAction"), false);
  assert.equal(isLocalListCommand("RoomCommand"), false);
});

// The `&screen=` return hint becomes the list's back button:
//   settings&screen=about -> ChangeScreen(about,1) + TriggerAction(ListExit)
// so whatever we name is where back goes. About's own back button names About,
// which would trap the user between two screens.
test("the return hint is read off a browse identifier", () => {
  assert.deepEqual(splitScreenHint("settings&screen=about"), { uri: "settings", screen: "about" });
  // The root directory has an EMPTY identifier -- the hint is the whole thing.
  assert.deepEqual(splitScreenHint("&screen=0"), { uri: "", screen: "0" });
  assert.deepEqual(splitScreenHint("_sessions&screen=cable-101"),
    { uri: "_sessions", screen: "cable-101" });
});

test("identifiers without a return hint are left alone", () => {
  // A row's numeric step, and the favourites' own target, carry no hint.
  for (const uri of ["5", "", "_watch", "/tr2/abc/directory/browse"]) {
    assert.equal(splitScreenHint(uri), null, uri);
  }
});

test("substituting the hint keeps the identifier intact", () => {
  const hint = splitScreenHint("settings&screen=about")!;
  assert.equal(withScreenHint(hint.uri, "0"), "settings&screen=0");
  assert.equal(withScreenHint("", "tv"), "&screen=tv");
});
