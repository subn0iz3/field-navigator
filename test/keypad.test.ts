// The hardware keypad, and the popups it drives.
//
// A key is not a click: each key has up to four event tags (onPress, onRelease,
// onLongPress, onLongPressRepeat) that fire at different times. A tap must send
// only press and release.

import { test } from "node:test";
import assert from "node:assert/strict";

import { parseGui } from "../src/gui/guiModel.ts";
import { eventsForPhase, keyTiming, createKeyDriver, DEFAULT_LONG_PRESS_MS, HOLD_FAILSAFE_MS } from "../src/gui/keypad.ts";
import { renderScreen, renderPopup } from "../src/gui/renderHtml.ts";
import { RS } from "../src/protocol/constants.ts";

// VOLUP carries all four phases plus a media-only popup, POWER sets its own
// long-press delay, HOME has press only.
const FIXTURE = `<?xml version="1.0" encoding="UTF-8"?><doc>` +
  `<keypadMapping>` +
  `<key id="POWER" code="#0001" longPressDelay="2000">` +
  `<onRelease callback="TriggerAction"><param>RoomCommand${RS}POWER${RS}press</param></onRelease>` +
  `<onLongPress callback="ShowPopup"><param>PowerOffConfirm</param></onLongPress></key>` +
  `<key id="HOME" code="#0002">` +
  `<onPress callback="ChangeScreen"><param>0</param><param>SLIDE_LEFT</param></onPress></key>` +
  `<key id="VOLUP" code="#0020" repeat="120">` +
  `<onPress callback="TriggerAction"><param>RoomCommand${RS}VOL_UP${RS}press</param></onPress>` +
  `<onRelease callback="TriggerAction"><param>RoomCommand${RS}VOL_UP${RS}release</param></onRelease>` +
  `<onLongPress callback="TriggerAction"><param>RoomCommand${RS}VOL_UP${RS}longPress</param></onLongPress>` +
  `<onLongPressRepeat callback="TriggerAction"><param>RoomCommand${RS}VOL_UP${RS}repeat</param></onLongPressRepeat>` +
  `<onPress callback="ShowPopup" hidden="[[hiddenWithoutActiveMedia]]">` +
  `<param>VolumeUp</param><param></param><param>1000</param></onPress></key>` +
  `</keypadMapping>` +
  `<screen id="0" type="Custom"><textView text="hi"/></screen>` +
  `<popupStyle id="VolumeUp" x="10" y="271" height="258" width="460" backgroundColor="#FF454545">` +
  `<progressBar x="15" y="128" height="10" width="430" edgeRadius="5" progressBarColor="#FFFFFFFF" ` +
  `backgroundColor="#FF636363" value="[[volume]]"/></popupStyle>` +
  `</doc>`;

const keyNamed = (id: string) => {
  const k = parseGui(FIXTURE).keypad.find((x) => x.id === id);
  assert.ok(k, `key ${id} parsed`);
  return k!;
};

test("a key carries its own long-press delay and repeat interval", () => {
  assert.equal(keyTiming(keyNamed("POWER")).longPressDelay, 2000, "explicit longPressDelay wins");
  assert.equal(keyTiming(keyNamed("VOLUP")).repeat, 120, "repeat is the interval between repeats");
  // Most keys declare a repeat but no delay, so the default has to be right.
  assert.equal(keyTiming(keyNamed("VOLUP")).longPressDelay, DEFAULT_LONG_PRESS_MS);
});

test("each phase fires only its own events", () => {
  const volup = keyNamed("VOLUP");
  const press = eventsForPhase(volup, "press");
  assert.equal(press.length, 2, "the room command and the volume popup");
  assert.ok(press.every((e) => e.type === "onPress"));

  assert.deepEqual(eventsForPhase(volup, "release").map((e) => e.params[0]),
    [`RoomCommand${RS}VOL_UP${RS}release`]);
  assert.deepEqual(eventsForPhase(volup, "longPress").map((e) => e.params[0]),
    [`RoomCommand${RS}VOL_UP${RS}longPress`]);
  assert.deepEqual(eventsForPhase(volup, "longPressRepeat").map((e) => e.params[0]),
    [`RoomCommand${RS}VOL_UP${RS}repeat`]);
});

test("a tap never fires the long-press events", () => {
  const volup = keyNamed("VOLUP");
  const tap = [...eventsForPhase(volup, "press"), ...eventsForPhase(volup, "release")];
  assert.ok(!tap.some((e) => /longPress/i.test(e.params[0] ?? "")), "no longPress on a tap");
  assert.equal(tap.length, 3, "press pair plus the popup, and nothing else");
});

// POWER declares no onPress; synthesising one would send a command the
// hardware never sends.
test("a phase a key does not declare produces nothing", () => {
  assert.deepEqual(eventsForPhase(keyNamed("POWER"), "press"), []);
  assert.deepEqual(eventsForPhase(keyNamed("HOME"), "release"), []);
  assert.deepEqual(eventsForPhase(keyNamed("HOME"), "longPressRepeat"), []);
});

// The volume OSD is a popupStyle, not a screen; treating ShowPopup("VolumeUp")
// as a screen change would navigate away.
test("popupStyle overlays are parsed alongside screens", () => {
  const gui = parseGui(FIXTURE);
  assert.ok(!gui.screens.some((s) => s.id === "VolumeUp"), "not a screen");
  const popup = gui.popups.find((p) => p.id === "VolumeUp");
  assert.ok(popup, "VolumeUp popup parsed");
  assert.equal(popup!.attrs.width, "460");
});

test("an event's hidden binding is kept, so a media-only popup can be skipped", () => {
  const popupEvent = eventsForPhase(keyNamed("VOLUP"), "press").find((e) => e.callback === "ShowPopup");
  assert.equal(popupEvent?.hidden, "[[hiddenWithoutActiveMedia]]");
});

test("progressBar draws its fill from the bound value", () => {
  const gui = parseGui(FIXTURE);
  const popup = gui.popups.find((p) => p.id === "VolumeUp")!;
  const html = renderScreen(popup, { volume: "35" });
  assert.match(html, /class="el progressBar/);
  assert.match(html, /width:35%/, "fill tracks [[volume]]");
  assert.match(html, /rgba\(255,255,255,1\.000\)/, "progressBarColor fills");
});

// Drives the key sequencing with a fake clock.
function driver(id: string) {
  const key = keyNamed(id);
  let t = 0;
  const fired: string[] = [];
  const d = createKeyDriver(key, { fire: (p) => fired.push(p), now: () => t });
  return {
    fired,
    press: () => d.press(),
    release: () => d.release(),
    /** Advance the clock in 10ms ticks. */
    hold(ms: number) { for (let i = 0; i < ms; i += 10) { t += 10; d.tick(); } },
  };
}

test("a tap fires press then release", () => {
  const d = driver("VOLUP");
  d.press();
  d.hold(100);          // well under the 500ms default
  d.release();
  assert.deepEqual(d.fired, ["press", "release"]);
});

// Like the hardware, a long press swallows the release.
test("a long press suppresses the release", () => {
  const d = driver("VOLUP");
  d.press();
  d.hold(560);          // past longPressDelay (500), before the first repeat
  d.release();
  assert.deepEqual(d.fired, ["press", "longPress"], "no release after a long press");
});

test("holding repeats at the key's own interval, after the long press", () => {
  const d = driver("VOLUP");        // repeat="120"
  d.press();
  d.hold(1000);
  d.release();
  assert.equal(d.fired[0], "press");
  assert.equal(d.fired[1], "longPress");
  assert.ok(d.fired.slice(2).every((p) => p === "longPressRepeat"), "then only repeats");
  // ~500ms of repeats at 120ms, and no release to close it out.
  assert.ok(d.fired.length >= 5 && d.fired.length <= 7, `got ${d.fired.length}: ${d.fired.join(",")}`);
});

// Most keys stop repeating at a hold failsafe; VOLUP is one of them.
test("a non-exempt key stops repeating at the failsafe", () => {
  const d = driver("VOLUP");
  d.press();
  d.hold(HOLD_FAILSAFE_MS + 2000);
  const repeats = d.fired.filter((p) => p === "longPressRepeat").length;
  // 8001ms of repeats at 120ms is ~62; two more seconds would add ~16 more.
  assert.ok(repeats < 70, `failsafe should cap the repeats, got ${repeats}`);
  d.release();
  assert.ok(!d.fired.includes("release"), "the failsafe release is itself suppressed");
});

test("POWER is exempt from the failsafe and keeps its own 2s hold", () => {
  const d = driver("POWER");        // longPressDelay="2000", code #0001 -> exempt
  d.press();
  assert.deepEqual(d.fired, [], "POWER declares no onPress");
  d.hold(1500);
  assert.deepEqual(d.fired, [], "not yet -- its delay is 2000ms, not the 500ms default");
  d.hold(600);
  assert.deepEqual(d.fired, ["longPress"], "power-off confirmation, once");
});

// A popupStyle's <message> is the slot ShowPopup's second param fills.
test("a popup's message element renders the text it was shown with", () => {
  const popup = {
    tag: "popupStyle", id: "message", attrs: { x: "0", y: "540", width: "480", height: "260" },
    events: [], children: [
      { tag: "message", attrs: { font: "normal", alignment: "Center", width: "460", height: "130" }, children: [], events: [] },
    ],
  };
  const html = renderPopup(popup as never, {}, { popupText: "No sources in this room" });
  assert.match(html, /No sources in this room/);
  const empty = renderPopup(popup as never, {}, {});
  assert.ok(!/No sources/.test(empty));
});
