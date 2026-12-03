// GUI layer. Inline fixtures use a real layout's shapes; the capture-backed
// test also runs when capture/gui.xml exists (written by `npm run pair`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

import { parseXml, findAll, decodeEntities } from "../src/gui/xml.ts";
import { parseGui, parseGuiData, resolveBindings, actionToCommand } from "../src/gui/guiModel.ts";
import { argbToCss, renderScreen, renderPopup, PANEL_CSS } from "../src/gui/renderHtml.ts";
import { RS } from "../src/protocol/constants.ts";

// ARGB colors, [[bindings]], RS-joined action params.
const FIXTURE = `<?xml version="1.0" encoding="UTF-8"?><doc>` +
  `<keypadMapping><key id="POWER" code="#0001" longPressDelay="2000">` +
  `<onRelease callback="TriggerAction"><param>RoomCommand${RS}POWER${RS}press</param></onRelease>` +
  `</key></keypadMapping>` +
  `<screen id="0" type="Custom" x="0" y="0" width="480" height="300">` +
  `<header height="100"><textView x="92" y="0" width="296" height="100" alignment="Center" ` +
  `font="large" textColor="#FFFFFFFF" id="title" text="[[room_name]]"/></header>` +
  `<button x="0" y="0" width="119" height="90" backgroundColor="#16FFFFFF" hidden="[[hideIt]]">` +
  `<icon width="119" height="90" icoFont="symbol" icoChar="#E097" icoColor="#FFD0021B"/>` +
  `<onClick callback="TriggerAction"><param>RoomCommand${RS}PROGRAM_A</param></onClick></button>` +
  `</screen></doc>`;

test("xml parser: attributes, self-closing tags, entities", () => {
  const doc = parseXml(FIXTURE);
  assert.equal(doc.tag, "doc");
  const screens = findAll(doc, "screen");
  assert.equal(screens.length, 1);
  assert.equal(screens[0].attrs.width, "480");
  assert.equal(findAll(doc, "icon")[0].attrs.icoChar, "#E097");
  assert.equal(decodeEntities("a&amp;b&#x2F;c"), "a&b/c");
});

// RS can arrive as the bare entity `&1E;`; left unconverted it would silently
// corrupt a command.
test("decodeEntities: bare hex entities like &1E; decode to RS", () => {
  assert.equal(decodeEntities("ListAction&1E;click&1E;42"), `ListAction${RS}click${RS}42`);
  assert.equal(decodeEntities("&1e;"), RS, "case-insensitive");
  assert.equal(decodeEntities("a&amp;b&#x2F;c"), "a&b/c", "existing forms still work");
  assert.equal(decodeEntities("&nope;"), "&nope;", "unknown named entities pass through");
});

test("parseGui: screens, keypad mapping, and binding keys", () => {
  const gui = parseGui(FIXTURE);
  assert.deepEqual(gui.screens.map((s) => s.id), ["0"]);
  assert.deepEqual(gui.keypad, [{
    id: "POWER",
    code: "#0001",
    events: [{ type: "onRelease", callback: "TriggerAction", params: [`RoomCommand${RS}POWER${RS}press`] }],
    // Keys that omit it fall back to the 500ms default.
    longPressDelay: 2000,
  }]);
  assert.deepEqual(gui.bindingKeys.sort(), ["hideIt", "room_name"]);
});

test("guidata: element map, push actions, and binding substitution", () => {
  const data = parseGuiData(
    `<?xml version="1.0"?><update priority="0">` +
    `<version tr2version="1.80.2-332a27ba"></version>` +
    `<element key="room_name">Test Room</element><element key="hideIt">1</element>` +
    `<pushAction actionID="1" callback="SelectRoom"></pushAction></update>`,
  );
  assert.equal(data.values.room_name, "Test Room");
  assert.equal(data.version, "1.80.2-332a27ba");
  assert.deepEqual(data.pushActions, [{ callback: "SelectRoom", params: [] }]);
  assert.equal(resolveBindings("[[room_name]]", data.values), "Test Room");
  assert.equal(resolveBindings("[[missing]]", data.values), "", "unknown keys resolve empty");
});

test("action params are RS-joined UDP commands", () => {
  assert.deepEqual(actionToCommand(`RoomCommand${RS}PROGRAM_A`), { command: "RoomCommand", params: ["PROGRAM_A"] });
  assert.deepEqual(actionToCommand(`SetLevel${RS}42${RS}75`), { command: "SetLevel", params: ["42", "75"] });
});

// The layout's declared font sizes must win over any default.
test("font sizes come from the layout's <font-styles>, not guesses", () => {
  const withFonts = FIXTURE.replace("<screen",
    `<font-styles><font-style name="large" file="fontbold.ttf" size="32"/></font-styles><screen`);
  const gui = parseGui(withFonts);
  assert.deepEqual(gui.fontStyles.large, { name: "large", file: "fontbold.ttf", size: 32 });

  const html = renderScreen(gui.screens[0], { room_name: "Test Room" }, { fontStyles: gui.fontStyles });
  assert.match(html, /font-size:32px/);
  assert.match(html, /font-weight:700/, "fontbold.ttf renders bold");
});

// Icon glyphs are bitmap fonts served by the controller, decoded to PNG masks
// so icoColor can tint them. No glyph set ships with this tool; the caller
// supplies the table.
const GLYPHS = {
  symbol: { E00D: { w: 7, h: 9, advance: 11, uri: "data:image/png;base64,TESTGLYPH==" } },
  smallsymbol: {},
};

test("icons render the supplied bitmap glyph, tinted by icoColor", () => {
  const gui = parseGui(FIXTURE.replace('icoChar="#E097"', 'icoChar="#E00D"'));
  const html = renderScreen(gui.screens[0], {}, { glyphs: GLYPHS });
  assert.match(html, /mask-image:url\(data:image\/png;base64,/, "glyph mask emitted");
  assert.match(html, /class="glyph mask"/);
  // #FFD0021B on the <icon> must still drive the colour.
  assert.match(html, /color:rgba\(208,2,27,1\.000\)/);
});

test("an unknown codepoint falls back rather than breaking", () => {
  const gui = parseGui(FIXTURE.replace('icoChar="#E097"', 'icoChar="#EFFF"'));
  const html = renderScreen(gui.screens[0], {}, { glyphs: GLYPHS });
  assert.ok(!/mask-image/.test(html), "no glyph for an undecoded codepoint");
  assert.match(html, /&#xEFFF;/, "falls back to the raw codepoint");
});

// The same font filename carries very different glyph sets between controller
// builds, so the connected controller's table is the only correct source.
test("the controller's glyph table is what gets drawn", () => {
  const gui = parseGui(FIXTURE.replace('icoChar="#E097"', 'icoChar="#E00D"'));
  const runtime = {
    symbol: { E00D: { w: 7, h: 9, advance: 11, uri: "data:image/png;base64,RUNTIME==" } },
    smallsymbol: {},
  };
  const html = renderScreen(gui.screens[0], {}, { glyphs: runtime });
  assert.match(html, /RUNTIME==/, "uses the controller's glyph");
  assert.match(html, /width:7px;height:9px/, "uses the controller's metrics");

  // A codepoint the controller lacks falls back to the raw character.
  const missing = renderScreen(
    parseGui(FIXTURE.replace('icoChar="#E097"', 'icoChar="#E012"')).screens[0],
    {}, { glyphs: runtime },
  );
  assert.ok(!/mask-image/.test(missing), "no glyph when the controller's set lacks it");
  assert.match(missing, /&#xE012;/, "falls back to the raw codepoint");
});

// With no glyph table (offline, or fonts unavailable) icons degrade to their
// codepoints.
test("no glyph table at all still renders", () => {
  const gui = parseGui(FIXTURE.replace('icoChar="#E097"', 'icoChar="#E00D"'));
  const html = renderScreen(gui.screens[0], {});
  assert.ok(!/mask-image/.test(html), "no mask without a table");
  assert.match(html, /&#xE00D;/, "falls back to the raw codepoint");
});

test("colors are ARGB, not RGBA", () => {
  assert.equal(argbToCss("#FF141414"), "rgba(20,20,20,1.000)");
  assert.equal(argbToCss("#20FFFFFF"), "rgba(255,255,255,0.125)");
  assert.equal(argbToCss("#00000000"), "rgba(0,0,0,0.000)");
});

test("renderScreen: live values applied, hidden bindings honored", () => {
  const gui = parseGui(FIXTURE);
  const shown = renderScreen(gui.screens[0], { room_name: "Test Room", hideIt: "0" });
  assert.match(shown, /Test Room/);
  assert.match(shown, /rgba\(255,255,255,0\.086\)/, "backgroundColor #16FFFFFF -> rgba");
  assert.ok(!/display:none/.test(shown), "button visible when hideIt=0");

  const hidden = renderScreen(gui.screens[0], { room_name: "Test Room", hideIt: "1" });
  assert.match(hidden, /display:none/, "button hidden when hideIt=1");

  // The click action must survive into the DOM for the UDP channel to use.
  assert.match(shown, /data-events=/);
  assert.match(shown, /TriggerAction/);
});

test("real captured gui.xml parses (skipped without a capture)", { skip: !existsSync(new URL("../capture/gui.xml", import.meta.url)) }, () => {
  const xml = readFileSync(new URL("../capture/gui.xml", import.meta.url), "utf8");
  const gui = parseGui(xml);
  assert.ok(gui.screens.length > 10, `expected many screens, got ${gui.screens.length}`);
  assert.ok(gui.keypad.length > 0, "keypad mapping present");
  // Every screen must render without throwing.
  for (const s of gui.screens) assert.equal(typeof renderScreen(s, {}), "string");
});

// graphicElement type="Rectangle" is the common panel fill.
test("renderScreen: graphicElement Rectangle draws its fill", () => {
  const html = renderScreen(
    { tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "graphicElement", attrs: {
        type: "Rectangle", x: "10", y: "225", width: "460", height: "400",
        elementColor: "#FF454545", edgeRadius: "8",
      }, children: [], events: [] },
    ] },
    {},
  );
  assert.match(html, /background-color:rgba\(69,69,69,1\.000\)/, "elementColor fills the rectangle");
  assert.match(html, /border-radius:8px/, "edgeRadius rounds the corners");
});

// HLine takes its thickness from height.
test("renderScreen: graphicElement HLine still draws as a rule", () => {
  const html = renderScreen(
    { tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "graphicElement", attrs: {
        type: "HLine", x: "0", y: "70", width: "480", height: "2", elementColor: "#FF808080",
      }, children: [], events: [] },
    ] },
    {},
  );
  assert.match(html, /background-color:rgba\(128,128,128,1\.000\)/);
  assert.match(html, /height:2px/);
});

// PixelCenter is the most common alignment. It likely differs subtly from
// Center on the hardware, but CSS cannot express that, so both centre.
test("renderScreen: PixelCenter centres, like Center", () => {
  const screen = (alignment: string) => ({
    tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "button", attrs: { x: "0", y: "0", width: "239", height: "154" }, events: [], children: [
        { tag: "textView", attrs: { width: "239", height: "154", text: "CC", alignment }, children: [], events: [] },
      ] },
    ],
  });
  for (const a of ["PixelCenter", "Center"]) {
    const html = renderScreen(screen(a) as never, {});
    assert.match(html, /justify-content:center/, `${a} centres horizontally`);
    assert.match(html, /align-items:center/, `${a} centres vertically`);
  }
});

test("renderScreen: an unknown alignment is still ignored, not interpolated", () => {
  const html = renderScreen({
    tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "textView", attrs: { text: "x", alignment: "nonsense\";color:red" }, children: [], events: [] },
    ],
  } as never, {});
  assert.ok(!/color:red/.test(html), "project-supplied alignment never reaches the style attribute");
});

// <dots> is the page indicator on screens that page (see swipe).
test("renderScreen: dots draw the page indicator, with one active", () => {
  const html = renderScreen({
    tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "dots", attrs: {
        y: "645", height: "12", noDots: "3", activeDot: "2",
        foregroundColor: "#FFAFAFAF", activeForegroundColor: "#FFFFFFFF",
      }, children: [], events: [] },
    ],
  } as never, {});
  const dots = [...html.matchAll(/class="dot( active)?"/g)];
  assert.equal(dots.length, 3, "three dots");
  assert.equal(dots.filter((d) => d[1]).length, 1, "exactly one active");
  assert.match(html, /rgba\(175,175,175,1\.000\)/, "inactive dots use foregroundColor");
  assert.match(html, /rgba\(255,255,255,1\.000\)/, "the active dot uses activeForegroundColor");
});

// noDots="" (an unset binding) draws nothing.
test("renderScreen: a dots element with no count draws nothing", () => {
  const html = renderScreen({
    tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "dots", attrs: { y: "645", height: "12", noDots: "", activeDot: "1" }, children: [], events: [] },
    ],
  } as never, {});
  assert.ok(!/class="dot/.test(html), "no dots without a count");
});

// The status bar is a <header> at the top level of gui_xml, outside every screen.
test("parseGui: the top-level header is the status bar, not a screen's header", () => {
  const gui = parseGui(
    `<?xml version="1.0"?><doc>` +
    `<header height="30" backgroundColor="#33111111">` +
    `<guiClock id="Clock" x="200" y="4" text="[[tr2.clock]]" clockType="rtc"/></header>` +
    `<screen id="0" type="Custom"><header height="100"><textView text="title"/></header></screen>` +
    `</doc>`,
  );
  assert.ok(gui.statusBar, "status bar parsed");
  assert.equal(gui.statusBar!.attrs.height, "30");
  assert.equal(gui.statusBar!.children[0].tag, "guiClock");
  // The screen keeps its own header.
  assert.equal(gui.screens[0].children[0].tag, "header");
});

test("renderScreen: guiClock shows its bound time, or the local one for an rtc", () => {
  const clock = (attrs: Record<string, string>) => ({
    tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "guiClock", attrs, children: [], events: [] },
    ],
  });
  const bound = renderScreen(clock({ text: "[[tr2.clock]]" }) as never, { "tr2.clock": "14:05" });
  assert.match(bound, />14:05</, "the controller's value wins");

  // clockType="rtc": the remote uses its own clock, so show local time.
  const rtc = renderScreen(clock({ text: "[[tr2.clock]]", clockType: "rtc" }) as never, {});
  assert.match(rtc, /\d{1,2}:\d{2}/, "falls back to local time");

  const plain = renderScreen(clock({ text: "[[tr2.clock]]" }) as never, {});
  assert.ok(!/\d{1,2}:\d{2}/.test(plain), "no invented time without an rtc");
});

// The home screen's "now playing" panel is an empty `<screen id="active">` in
// gui_xml; its elements (art, track, source, onClicks) arrive in guidata as
// `<screenContent id="active">`.
test("parseGuiData: screenContent carries elements, not values", () => {
  const data = parseGuiData(
    `<guidata><element key="volume">11</element>`
    + `<screenContent id="active">`
    + `<button x="130" y="0" width="211" height="211">`
    + `<image width="211" height="211" contentId="art.jpg"/>`
    + `<onClick callback="ChangeScreen"><param>player</param><param>0</param></onClick>`
    + `</button>`
    + `<textView x="20" y="228" width="440" height="35" text="You Don&apos;t Knock"/>`
    + `</screenContent></guidata>`,
  );
  assert.equal(data.values.volume, "11", "ordinary values still parse");
  const active = data.screenContent.active;
  assert.ok(active, "screenContent is surfaced by id");
  assert.equal(active.length, 2, "both children");
  assert.equal(active[0].tag, "button");
  assert.equal(active[0].events[0].callback, "ChangeScreen", "its actions survive");
  assert.equal(active[1].attrs.text, "You Don't Knock");
});

test("renderScreen: a screen is filled from screenContent", () => {
  const screen = {
    tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "screen", attrs: { id: "active", x: "0", y: "0", width: "480", height: "300" },
        children: [], events: [] },
    ],
  } as never;

  assert.ok(!/nowplaying/.test(renderScreen(screen, {})), "nothing to draw without content");

  const html = renderScreen(screen, {}, {
    screenContent: {
      active: [
        { tag: "textView", attrs: { x: "20", y: "228", width: "440", height: "35", text: "nowplaying" },
          children: [], events: [] },
      ],
    },
  });
  assert.match(html, /nowplaying/, "the pushed content renders");
  assert.match(html, /top:228px/, "positioned inside the screen it belongs to");
});

// Later home pages reference the panel as `<screen type="Clone" source="active"/>`.
test("renderScreen: a Clone screen draws its source's content", () => {
  const html = renderScreen({
    tag: "screen", id: "1", attrs: {}, events: [], children: [
      { tag: "screen", attrs: { type: "Clone", source: "active", x: "0", y: "0", width: "480", height: "300" },
        children: [], events: [] },
    ],
  } as never, {}, {
    screenContent: {
      active: [{ tag: "textView", attrs: { x: "20", y: "228", text: "nowplaying" }, children: [], events: [] }],
    },
  });
  assert.match(html, /nowplaying/, "the clone shows what the source was given");
});

// <sliderIncrementing> is a <scrollBar> with a `step` (session room volume).
test("renderScreen: sliderIncrementing renders as a slider", () => {
  const html = renderScreen({
    tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "sliderIncrementing",
        attrs: { x: "80", y: "58", width: "380", height: "100", value: "11", step: "1",
                 minValue: "0", maxValue: "100", image: "slider.png" },
        children: [],
        events: [{ type: "onValueChange", callback: "TriggerAction", params: ["SetLevel\u001eList.SessionRooms_2\u001e"] }] },
    ],
  } as never, {});
  assert.match(html, /<input type="range"/, "a real control, not an empty box");
  assert.match(html, /value="11"/);
  assert.match(html, /min="0"/);
  assert.match(html, /max="100"/);
  assert.match(html, /step="1"/, "the incrementing part of the name");
  assert.match(html, /data-events=/, "the client needs its onValueChange to send SetLevel");
});

// A <key> inside a screen is a per-screen override (e.g. LIST rebinding HOME),
// not another physical key; only <keypadMapping> defines the keypad.
test("parseGui: only <keypadMapping> defines the remote's keys", () => {
  const gui = parseGui(
    `<doc><keypadMapping>`
    + `<key id="POWER" code="#0001"><onPress callback="TriggerAction"><param>a</param></onPress></key>`
    + `<key id="HOME" code="#0002"><onPress callback="ChangeScreen"><param>0</param></onPress></key>`
    + `</keypadMapping>`
    + `<screen id="LIST" type="FastList">`
    + `<key id="HOME"><onPress callback="TriggerAction"><param>ListExit</param></onPress></key>`
    + `</screen></doc>`,
  );
  assert.deepEqual(gui.keypad.map((k) => k.id), ["POWER", "HOME"], "two keys, not three");
  assert.deepEqual(gui.keypad.map((k) => k.code), ["#0001", "#0002"], "and both are real buttons");
});

// Battery/charging/radio bindings are filled by the hardware remote itself,
// never the controller; with none, draw nothing.
test("renderScreen: hardware indicators draw nothing without their bindings", () => {
  const bar = (values: Record<string, string>) => renderScreen({
    tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "image", attrs: { contentId: "batteryicon_set.png", activeFrame: "[[tr2.battery_state]]" },
        children: [], events: [] },
      { tag: "image", attrs: { contentId: "charging.png", hidden: "[[tr2.not_charging]]" },
        children: [], events: [] },
    ],
  } as never, values);

  const none = bar({});
  assert.ok(!/<img/.test(none), "no hardware state, no indicators");
  assert.ok(!/missing/.test(none), "not even the neutral box -- there is nothing to show");
  // If supplied, they get the neutral box like any other built-in image.
  const live = bar({ "tr2.battery_state": "3", "tr2.not_charging": "0" });
  assert.match(live, /class="el image missing"/);
});

// A textView's declared box is the constraint: long text is clipped, not spilled.
test("PANEL_CSS clips textView overflow", () => {
  assert.match(PANEL_CSS, /\.panel \.textView \{[^}]*overflow:hidden/);
});

// A nested <screen> is a positioned box (e.g. the tile grid at y=310), so its
// children resolve against it, not the panel.
test("renderScreen: a nested screen is positioned, not flowed", () => {
  const html = renderScreen({
    tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "screen", attrs: { x: "0", y: "310", width: "480", height: "320" }, events: [], children: [
        { tag: "button", attrs: { x: "1", y: "0", width: "158", height: "158" }, events: [], children: [
          { tag: "textView", attrs: { text: "Watch" }, children: [], events: [] },
        ] },
      ] },
    ],
  } as never, {});
  assert.match(html, /class="el screen"[^>]*top:310px/, "the nested screen carries its own y");
  assert.match(html, /position:absolute;left:0px;top:310px/);
});

// Layout XML is controller-supplied; assume it may be hostile.
test("render: icoChar that only STARTS with hex does not become markup", () => {
  const el = { tag: "icon", attrs: { icoChar: "#41;<img src=x onerror=alert(1)>" }, children: [], events: [] };
  const html = renderPopup(el as any);
  assert.ok(!html.includes("<img"), html);
  // A plain codepoint still falls back to its character reference.
  const ok = renderPopup({ ...el, attrs: { icoChar: "#E00D" } } as any);
  assert.ok(ok.includes("&#xE00D;"), ok);
});

test("render: a colour that is not hex never reaches the style attribute", () => {
  assert.equal(argbToCss('#"><svg'), undefined);
  assert.equal(argbToCss("#zzzzzzzz"), undefined);
  assert.equal(argbToCss("#FF1414"), "#FF1414");
  const el = { tag: "textView", attrs: { text: "x", backgroundColor: '#"><svg', textColor: "#/onx=1" }, children: [], events: [] };
  const html = renderPopup(el as any);
  assert.ok(!html.includes("<svg") && !html.includes("onx"), html);
});
