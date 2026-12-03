// The controller's four push actions: ChangeScreen, ShowPopup, SelectRoom,
// ReloadList.

import { test } from "node:test";
import assert from "node:assert/strict";

import { pushIntent } from "../src/gui/pushAction.ts";
import { parseGuiData } from "../src/gui/guiModel.ts";

test("ChangeScreen carries an already-resolved screen id", () => {
  // The screen id arrives already resolved; no lookup on our side.
  assert.deepEqual(pushIntent({ callback: "ChangeScreen", params: ["ListenWatch_12", "0"] }),
    { kind: "screen", screenId: "ListenWatch_12" });
});

// The volume OSD arrives as a ShowPopup with the controller's own dwell (1000).
test("ShowPopup carries the popup id and cerebellum's dwell", () => {
  assert.deepEqual(pushIntent({ callback: "ShowPopup", params: ["VolumeUp", "", "1000"] }),
    { kind: "popup", id: "VolumeUp", dwellMs: 1000 });
  assert.deepEqual(pushIntent({ callback: "ShowPopup", params: ["PullStream", "", "4000"] }),
    { kind: "popup", id: "PullStream", dwellMs: 4000 });
  // A popup with no dwell stays up until something hides it.
  assert.deepEqual(pushIntent({ callback: "ShowPopup", params: ["PowerOffConfirm"] }),
    { kind: "popup", id: "PowerOffConfirm" });
});

test("SelectRoom and ReloadList take no params", () => {
  assert.deepEqual(pushIntent({ callback: "SelectRoom", params: [] }), { kind: "selectRoom" });
  assert.deepEqual(pushIntent({ callback: "ReloadList", params: [] }), { kind: "reloadList" });
});

test("an empty target is not an instruction", () => {
  assert.deepEqual(pushIntent({ callback: "ChangeScreen", params: [""] }), { kind: "unknown", callback: "ChangeScreen" });
  assert.deepEqual(pushIntent({ callback: "ShowPopup", params: [] }), { kind: "unknown", callback: "ShowPopup" });
  assert.deepEqual(pushIntent({ callback: "Nonsense", params: [] }), { kind: "unknown", callback: "Nonsense" });
});

// What guidata_xml returns to a paired remote until a room is bound.
test("an unbound remote's guidata asks for a room", () => {
  const data = parseGuiData(
    `<?xml version="1.0"?><update priority="0">` +
    `<pushAction actionID="1" callback="SelectRoom"></pushAction>` +
    `</update>`,
  );
  assert.equal(data.pushActions.length, 1);
  assert.deepEqual(pushIntent(data.pushActions[0]), { kind: "selectRoom" });
});

// ShowPopup's second param is the popup's text: list rows use
// `ShowPopup␞message␞<text>`, filling the popupStyle's empty <message>.
test("ShowPopup carries the popup's text as well as its dwell", () => {
  assert.deepEqual(pushIntent({ callback: "ShowPopup", params: ["message", "No sources in this room", ""] }),
    { kind: "popup", id: "message", text: "No sources in this room" });
  // The volume popups have their text blanked by cerebellum.
  assert.deepEqual(pushIntent({ callback: "ShowPopup", params: ["VolumeUp", "", "1000"] }),
    { kind: "popup", id: "VolumeUp", dwellMs: 1000 });
});
