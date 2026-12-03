// Load the BUILT Android asset the way the WebView does -- over file://, with a
// stand-in for the Java bridge -- and drive a startup. Unit tests import modules
// directly and never load the page, so this is what catches file:// faults
// (absolute script src, module scripts failing CORS) that fail silently.
//
//   CHROME=/path/to/chromium node scripts/webview-harness.mjs [gui.xml guidata.xml] [flags]
// Run after scripts/build-android.mjs. Requires puppeteer-core.
import puppeteer from "puppeteer-core";
import { readFileSync } from "node:fs";
// Optional gui/guidata captures to answer with; without them only the load
// path is exercised.
const args = process.argv.slice(2);
// --unbound: a new pairing with no room bound. The controller answers the
// layout with a 500 and asks for a room through guidata.
const unbound = args.includes("--unbound");
// --unreachable: a stored pairing whose controller is gone. The app must fall
// back to the picker and "forget" must still work.
const unreachable = args.includes("--unreachable");
// --about-loop walks Settings > About > back > back and checks the user is not
// trapped between About and Settings. About's back button requests
// `settings&screen=about`, naming itself as the return screen. The controller
// answers either with a screen exit (--about-loop) or a listback
// (--about-loop-pop); both must leave the directory.
const popVariant = args.includes("--about-loop-pop");
const aboutLoop = popVariant || args.includes("--about-loop");
const [guiPath, guidataPath] = args.filter((a) => !a.startsWith("--"));
const read = (path, fallback) => (path ? readFileSync(path, "utf8") : fallback);

const BROWSE = "/tr2/abc123/directory/browse";
const LISTBACK = "/tr2/abc123/directory/listback";
const backButton = (events) => `<button x="0" y="0" height="100" width="92">${events}</button>`;
const changeScreen = (...params) =>
  `<onClick callback="ChangeScreen">${params.map((p) => `<param>${p}</param>`).join("")}</onClick>`;
const listExit = `<onClick callback="TriggerAction"><param>ListExit</param></onClick>`;
/** A screen whose header back button re-enters the directory, as About does. */
const overlayScreen = (id, hint) => `<screen type="Custom" id="${id}"><header height="100">`
  + backButton(changeScreen("LIST", "0", BROWSE, hint))
  + `<textView x="92" y="0" height="100" width="296" text="${id}"/></header></screen>`;
const LOOP_GUI = `<doc><keypadMapping>`
  + `<key id="HOME" code="#0002"><onPress callback="ChangeScreen">`
  + `<param>0</param><param>SLIDE_LEFT</param></onPress></key>`
  + `</keypadMapping>`
  + `<screen type="Custom" id="0"><header height="100">`
  + backButton(changeScreen("LIST", "1", BROWSE, "&amp;screen=0"))
  + `<textView x="92" y="0" height="100" width="296" text="Front Room"/></header></screen>`
  + overlayScreen("about", "settings&amp;screen=about")
  + `</doc>`;

const gui = aboutLoop ? LOOP_GUI : read(guiPath, '<doc><keypadMapping/><screen id="0" type="Custom"/></doc>');
// Optional icon fonts (FONT_SYMBOL=..., FONT_SMALLSYMBOL=...), handed in as
// bytes; without them icons fall back to their codepoints.
const FONTS = {
  symbol: process.env.FONT_SYMBOL ? readFileSync(process.env.FONT_SYMBOL).toString("base64") : "",
  smallsymbol: process.env.FONT_SMALLSYMBOL
    ? readFileSync(process.env.FONT_SMALLSYMBOL).toString("base64") : "",
};
const guidata = read(guidataPath, "<update/>");
console.log(`  fonts: symbol ${FONTS.symbol.length}b64 smallsymbol ${FONTS.smallsymbol.length}b64`);
console.log(`  gui_xml ${(gui.length/1024).toFixed(0)} KB, guidata ${(guidata.length/1024).toFixed(0)} KB`);

const CHROME = process.env.CHROME;
if (!CHROME) {
  console.error("set CHROME to a Chrome or Chromium executable");
  process.exit(2);
}
const b = await puppeteer.launch({ executablePath: CHROME,
  headless: true, args: ["--no-sandbox", "--allow-file-access-from-files"] });
const p = await b.newPage();
await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
p.on("pageerror", e => console.log(`  [pageerror] ${e.message.slice(0,160)}`));
p.on("console", m => { if (m.text().startsWith("takeBody")) console.log("  " + m.text()); else if (m.type() === "error") console.log(`  [error] ${m.text().slice(0,140)}`); });

const ROOMS = `<listContent listLength="1" listOffset="0">`
  + `<listButton id="r1" height="120">`
  + `<textView text="Front Room" x="20" y="40" width="300" height="35"/>`
  + `<onClick callback="FTUEInteraction"><param>/tr2/abc123/setup/7</param></onClick>`
  + `</listButton></listContent>`;

/**
 * A minimal directory. A list reached by NAME builds its back button from the
 * caller's `&screen=` hint (`settings&screen=about` -> `ChangeScreen(about,1)
 * + ListExit`); a list reached by numeric STEP gets
 * `ChangeScreen(LIST,-1,…/listback,)`.
 */
const listXml = (title, back, rows) =>
  `<listContent listLength="${rows.length}" listOffset="0">`
  + `<header height="100">${backButton(back)}`
  + `<textView x="92" y="0" height="100" width="296" text="${title}"/></header>`
  + rows.join("") + `</listContent>`;
// Replaced per request with the screen the caller named.
const HINT = "__HINT__";
const SETTINGS_ROWS = [
  `<listButton id="set0" height="120"><textView text="About" x="120" y="45" width="255" height="35"/>`
  + `<onClick callback="TriggerAction"><param>ListActionclick1</param></onClick>`
  + changeScreen("about", "SLIDE_RIGHT") + `</listButton>`,
];
const DIR = {
  root: listXml("Front Room", changeScreen(HINT, "1") + listExit, [
    `<listButton id="root0" height="120"><textView text="Settings" x="120" y="45" width="255" height="35"/>`
    + changeScreen("LIST", "SLIDE_RIGHT", BROWSE, "5") + `</listButton>`,
  ]),
  // Entered by name: back uses the hint, or (pop variant) a listback.
  settingsByName: listXml("Settings",
    popVariant ? changeScreen("LIST", "-1", LISTBACK, "") : changeScreen(HINT, "1") + listExit,
    SETTINGS_ROWS),
  // Entered by step: back climbs one level instead.
  settingsByStep: listXml("Settings", changeScreen("LIST", "-1", LISTBACK, ""), SETTINGS_ROWS),
  hint: HINT,
};

await p.evaluateOnNewDocument((guiXml, guiData, unbound, ROOMS, FONTS, unreachable, aboutLoop, DIR) => {
  const store = new Map();
  if (unreachable) {
    store.set("remoteId", "aabbccddeeff");
    store.set("pairing", JSON.stringify({
      host: "198.18.0.99", remoteId: "aabbccddeeff", ip: "198.18.0.9", mac: "021111111111",
      privateKeyHex: "11".repeat(32), publicKeyHex: "22".repeat(32), sharedSecretHex: "33".repeat(32),
    }));
  }
  const settle = (id, value) => setTimeout(() => window.__fieldnav.settle(JSON.stringify({ id, value })), 5);
  const enc = (s) => btoa(unescape(encodeURIComponent(s)));
  window.__calls = [];
  window.__browses = [];
  const bodies = new Map();
  const answer = (id, status, b64) => { bodies.set(id, b64 || ""); settle(id, { status, headers: {} }); };
  window.FieldNavNative = {
    load: (k) => store.get(k) ?? null,
    save: (k, v) => store.set(k, v),
    remove: (k) => store.delete(k),
    localIp: () => "198.18.0.9",
    http: (id, method, url) => {
      if (unreachable) {
        return setTimeout(() => window.__fieldnav.settle(JSON.stringify({
          id, error: "failed to connect to /198.18.0.99 (port 3001): connect failed",
        })), 4);
      }
      window.__calls.push(url.replace(/^http:\/\/[^/]+/, ""));
      if (url.includes("/key")) {
        const pub = new Uint8Array(32).fill(9);
        let s = ""; for (const x of pub) s += String.fromCharCode(x);
        return answer(id, 200, btoa(s));
      }
      if (url.includes("gui_xml")) {
        return unbound ? answer(id, 500, enc("no room bound")) : answer(id, 200, enc(guiXml));
      }
      if (url.includes("guidata_xml")) {
        return answer(id, 200, enc(unbound
          ? '<update priority="0"><pushAction callback="SelectRoom"></pushAction></update>'
          : guiData));
      }
      if (aboutLoop && url.includes("directory/listback")) {
        window.__browses.push("LISTBACK");
        return answer(id, 200, enc(DIR.root.split(DIR.hint).join("0")));
      }
      if (url.includes("directory/browse")) {
        if (!aboutLoop) return answer(id, 200, enc(ROOMS));
        const uri = decodeURIComponent(/browseUri=([^&]*(?:&screen=[^&]*)?)/.exec(url)?.[1] ?? "");
        window.__browses.push(uri);
        const named = /^(.*)&screen=([^&]*)$/.exec(uri);
        const say = (tpl, screen) => answer(id, 200, enc(tpl.split(DIR.hint).join(screen)));
        if (named && named[1] === "") return say(DIR.root, named[2]);
        if (named) return say(DIR.settingsByName, named[2]);
        if (uri === "5") return answer(id, 200, enc(DIR.settingsByStep));
        return answer(id, 500, enc("no such list"));
      }
      // Icon fonts: the real app fetches these through Java.
      if (url.includes("/tr2assets/")) {
        const style = url.includes("smallsymbol") ? "smallsymbol" : "symbol";
        return FONTS[style] ? answer(id, 200, FONTS[style]) : answer(id, 404, "");
      }
      return answer(id, 404, "");
    },
    udpSend: (id) => settle(id, {}),
    udpListen: (id) => settle(id, {}),
    udpStopListening: () => {},
    takeBody: (id) => { const b = bodies.get(id) || ""; bodies.delete(id);
      console.log(`takeBody ${id} -> ${b.length} chars, head=${JSON.stringify(b.slice(0,12))}`); return b; },
    discover: (id) => settle(id, { replies: [] }),
  };
}, gui, guidata, unbound, ROOMS, FONTS, unreachable, aboutLoop, DIR);

const asset = new URL("../android/app/src/main/assets/www/index.html", import.meta.url).href;
await p.goto(asset, { waitUntil: "networkidle2" });
await new Promise(r => setTimeout(r, 2000));
// pair via the manual entry box
if (!unreachable) await p.evaluate(() => { document.getElementById("manualHost").value = "198.18.0.20";
  document.getElementById("manualGo").click(); });
await new Promise(r => setTimeout(r, 9000));
console.log("status  :", await p.evaluate(() => document.getElementById("status")?.textContent));
console.log("screen  :", await p.evaluate(() => document.getElementById("screenName")?.textContent));
console.log("panel   :", await p.evaluate(() => (document.querySelector(".panel")?.textContent||"").replace(/\s+/g," ").trim().slice(0,80)));
console.log("http    :", await p.evaluate(() => window.__calls));
console.log("glyphs  :", await p.evaluate(() => document.querySelectorAll(".panel .glyph.mask").length), "as masks,",
  await p.evaluate(() => [...document.querySelectorAll(".panel .glyph")].filter(g => !g.classList.contains("mask")).length), "as codepoints");
console.log("images  :", await p.evaluate(() => [...document.querySelectorAll(".panel img")].map(i => {
  const ok = i.complete && i.naturalWidth > 0;
  return `${ok ? "OK  " : "MISS"} ${i.getAttribute("src")?.slice(0, 58) || "(no src)"}`;
})));
console.log("empty   :", await p.evaluate(() => [...document.querySelectorAll(".panel .image")].filter(d => !d.querySelector("img")).length), "image elements drew nothing at all");
if (unreachable) {
  await p.evaluate(() => {
    document.getElementById("tools").click();
    document.getElementById("forget").click();
  });
  await new Promise((r) => setTimeout(r, 3000));
  console.log("escape  :", await p.evaluate(() =>
    window.FieldNavNative.load("pairing") ? "BROKEN -- pairing still stored" : "ok, pairing cleared"));
}
if (aboutLoop) {
  const where = () => p.evaluate(() => document.getElementById("screenName")?.textContent ?? "?");
  // Tap the first thing on the display whose events contain `needle`.
  const tap = async (needles, what) => {
    const hit = await p.evaluate((needles) => {
      const el = [...document.querySelectorAll("[data-events]")].find((e) =>
        [].concat(needles).some((n) => e.getAttribute("data-events").includes(n)));
      if (el) el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return Boolean(el);
    }, needles);
    await new Promise((r) => setTimeout(r, 1200));
    console.log(`  ${what.padEnd(20)} ${hit ? "->" : "!! not on screen ->"} ${await where()}`);
  };
  console.log("walk    : Settings > About > back > back");
  await tap('"params":["LIST","1"', "open directory");
  await tap('"params":["LIST","SLIDE_RIGHT"', "Settings row");
  await tap('"params":["about","SLIDE_RIGHT"]', "About row");
  await tap('"params":["LIST","0"', "back (About)");
  // Either form of the list's back button, matched without assuming its target.
  await tap(['["ListExit"]', '"params":["LIST","-1"'], "back (Settings)");
  const ended = await where();
  console.log("browses :", await p.evaluate(() => window.__browses));
  console.log("escape  :", ended.includes("about")
    ? "BROKEN -- back from Settings landed on About again"
    : `ok, left the directory (${ended})`);
}
console.log("log     :", (await p.evaluate(() => [...document.querySelectorAll("#log div")].slice(0,6).map(d=>d.textContent.replace(/^\d+:\d+:\d+\s*/,"")))).join(" | "));
await b.close();
