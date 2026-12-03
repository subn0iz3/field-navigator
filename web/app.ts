// The UI, shared by the desktop page and the Android WebView, on the same
// parser/renderer the tests cover.
//
//   - load gui_xml, render the current screen or directory list
//   - apply guidata (poll + push), obey pushActions
//   - dispatch events: TriggerAction -> UDP command, ChangeScreen / ShowPopup /
//     HidePopup / list navigation -> handled locally

import { parseGui, parseGuiData, actionToCommand, resolveBindings, type Gui, type GuiEvent, type GuiElement, type KeypadKey } from "../src/gui/guiModel";
import { renderScreen, renderList, renderPopup, renderStatusBar, statusBarHeight, PANEL_CSS } from "../src/gui/renderHtml";
import { parseListContent } from "../src/gui/listModel";
import { emptyListState, mergeWindow, renderedRows, nextOffset, type ListWindowState, replaceRows } from "../src/gui/listPaging";
import type { GlyphTables } from "../src/gui/fontDecode";
import {
  parseListNav, pickEvents, parseFtueSetup, isLocalListCommand,
  splitScreenHint, withScreenHint,
} from "../src/gui/listNav";
import { pushIntent } from "../src/gui/pushAction";
import { detectSwipe, swipeEventTag } from "../src/gui/swipe";
import { eventsForPhase, keyTiming, createKeyDriver } from "../src/gui/keypad";
import { BridgeBackend, BackendError, type Backend } from "./backend";
import { DirectBackend } from "./directBackend";
import { isNative } from "../src/transport/nativeBridge";
import { APP_VERSION } from "./version";

// Inside the Android shell the client runs here; elsewhere the bridge does.
const backend: Backend = isNative() ? new DirectBackend() : new BridgeBackend();
/** Bound once: the renderer takes it as a plain function. */
const mediaUrl = (contentId: string) => backend.mediaUrl(contentId);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = $("panel");

/** The remote's screen size; layouts are absolutely positioned in it, so it is scaled, not reflowed. */
const PANEL_W = 480;
const PANEL_H = 800;

/** Where each hard key sits, as grid areas matching the template in index.html. */
const KEY_AREAS: Record<string, string> = {
  MUTE: "mute", HOME: "home", POWER: "power",
  BACK: "back", MENU: "menu",
  UP: "up", DOWN: "down", LEFT: "left", RIGHT: "right", OK: "ok",
  VOLUP: "volup", VOLDOWN: "voldown", CHUP: "chup", CHDOWN: "chdown",
};

/** Arrows and signs read faster than words on a key you press by feel. */
const KEY_LABELS: Record<string, string> = {
  UP: "▲", DOWN: "▼", LEFT: "◀", RIGHT: "▶",
  VOLUP: "VOL +", VOLDOWN: "VOL −", CHUP: "CH +", CHDOWN: "CH −",
};

/**
 * Scale the panel to the room the viewport has, never above 1. The wrapper is
 * sized to the SCALED result, since a transform does not affect layout.
 */
function fitPanel() {
  const wrap = panel.parentElement;
  if (!wrap) return;
  const box = wrap.parentElement ?? document.body;
  // Zero the wrapper first so its size does not feed into the measurement.
  wrap.style.width = wrap.style.height = "0";
  // Measure the REGION the panel sits in: `.device` shrink-wraps on mobile.
  const region = box.parentElement;

  // The hard keys share the column, so the panel gets what is left after them
  // and the box's padding and gap (read, not guessed). Key size depends on
  // width, not on the panel's scale, so this cannot feed back.
  const keys = document.getElementById("keypad");
  const boxStyle = getComputedStyle(box);
  // Landscape puts the keys BESIDE the panel, where they cost width, not height.
  const beside = boxStyle.flexDirection === "row";
  const keysBox = keys?.getBoundingClientRect();
  const gap = parseFloat((beside ? boxStyle.columnGap : boxStyle.rowGap) || "0") || 0;
  const padX = parseFloat(boxStyle.paddingLeft) + parseFloat(boxStyle.paddingRight);
  const padY = parseFloat(boxStyle.paddingTop) + parseFloat(boxStyle.paddingBottom);
  const keysHeight = keysBox && !beside ? keysBox.height + gap : 0;
  const keysWidth = keysBox && beside ? keysBox.width + gap : 0;

  const availWidth = (region?.clientWidth || document.documentElement.clientWidth)
    - keysWidth - padX;

  // Height only constrains the small-screen layout; a desktop page scrolls.
  // `main` gets exactly the height the header leaves. The fallback is
  // documentElement.clientHeight: window.innerHeight can report a pre-settle
  // figure on mobile.
  const small = window.matchMedia("(max-width: 900px)").matches;
  const availHeight = !small ? Infinity
    : (region?.clientHeight || document.documentElement.clientHeight - box.getBoundingClientRect().top)
      - keysHeight - padY;

  const scale = Math.min(1, availWidth / PANEL_W, availHeight / PANEL_H);
  wrap.style.transform = scale === 1 ? "" : `scale(${scale})`;
  wrap.style.width = `${PANEL_W * scale}px`;
  wrap.style.height = `${PANEL_H * scale}px`;
}
const screensSel = $<HTMLSelectElement>("screens");
const logEl = $("log");

let gui: Gui | null = null;
let values: Record<string, string> = {};
let current = "0";
// Decoded from the connected controller's fonts. Until loaded, icons draw
// their raw codepoint.
let glyphs: GlyphTables | undefined;
// GuiData.screenContent: elements pushed for a named screen (e.g. now playing).
let screenContent: Record<string, GuiElement[]> = {};
// A <popupStyle> overlay showing on top of the current screen, and the timer
// that takes it away again. ShowPopup's third param is the dwell in ms.
let popup: { id: string; text?: string; until?: ReturnType<typeof setTimeout> } | null = null;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let unsubscribePush: (() => void) | undefined;

function stopPolling() {
  clearInterval(pollTimer);
  pollTimer = undefined;
  unsubscribePush?.();
  unsubscribePush = undefined;
}

// Same as LIST_PAGE_SIZE in src/protocol/constants.ts.
const PAGE_SIZE = 64;

// How often a held key is re-evaluated; finer than any timing it resolves.
const KEY_TICK_MS = 20;

interface ListFrame {
  browseUri: string;
  title: string;
  scrollTop: number;
  state: ListWindowState;
  /** The list's header (title, back button). Arrives with the first window only; keep it. */
  header?: GuiElement;
  /** Cancels this frame's in-flight fetches when we navigate away from it. */
  abort: AbortController;
  /** Offsets already fetched or in flight, so we never ask twice. */
  requested: Set<number>;
}

// Empty stack = normal screen mode.
let listStack: ListFrame[] = [];
let paging = false;

const topFrame = () => (listStack.length ? listStack[listStack.length - 1] : null);

/**
 * The screen to return to when this directory visit ends, or null outside the
 * directory.
 *
 * The controller builds a list's back button from the `&screen=<id>` hint
 * (see splitScreenHint). About and Regulatory, reached FROM the settings list,
 * send `settings&screen=about` naming themselves, so settings and About would
 * point back at each other. We rewrite later hints in a visit to the screen
 * the directory was really opened from.
 *
 * Stepping from a row into About keeps the visit open; the back button's
 * ListExit, a hard key or a controller ChangeScreen ends it.
 */
let directoryOrigin: string | null = null;

/** Keep a visit's first return hint; rewrite later ones in the same visit to it. */
function browseFromOrigin(browseUri: string): string {
  const hint = splitScreenHint(browseUri);
  if (!hint) return browseUri;
  if (directoryOrigin === null) {
    directoryOrigin = hint.screen;
    return browseUri;
  }
  if (hint.screen === directoryOrigin) return browseUri;
  log(`back to ${directoryOrigin}, not ${hint.screen} (${hint.screen} is only reachable from here)`);
  return withScreenHint(hint.uri, directoryOrigin);
}

const style = document.createElement("style");
style.textContent = PANEL_CSS;
document.head.appendChild(style);

function log(msg: string, cls = "") {
  const line = document.createElement("div");
  if (cls) line.className = cls;
  line.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
  logEl.prepend(line);
  while (logEl.childElementCount > 200) logEl.lastElementChild!.remove();
}

function setStatus(text: string, ok = true) {
  $("status").textContent = text;
  $("dot").className = ok ? "dot" : "dot bad";
}

function render() {
  const frame = topFrame();
  if (frame) {
    const page = {
      listLength: frame.state.listLength, listOffset: 0,
      rows: renderedRows(frame.state), header: frame.header,
    };
    // The status bar stays up over a directory listing too.
    const barTop = statusBarHeight(gui?.statusBar);
    const bar = gui?.statusBar
      ? renderStatusBar(gui.statusBar, values, { fontStyles: gui.fontStyles, glyphs, screenContent, mediaUrl })
      : "";
    panel.innerHTML = bar
      + `<div class="screenLayer" style="position:absolute;left:0;right:0;top:${barTop}px;bottom:0">`
      + renderList(page, values, { fontStyles: gui?.fontStyles, glyphs, screenContent, mediaUrl })
      + `</div>`
      + popupHtml();
    $("screenName").textContent = `list: ${frame.title} (${page.rows.length}/${frame.state.listLength})`;
    const scroller = panel.querySelector<HTMLElement>(".listContent");
    if (scroller) {
      scroller.scrollTop = frame.scrollTop;
      scroller.addEventListener("scroll", () => { frame.scrollTop = scroller.scrollTop; }, { passive: true });
      observeTail(scroller);
    }
    return;
  }
  if (!gui) return;
  const screen = gui.screens.find((s) => s.id === current) ?? gui.screens[0];
  if (!screen) return;
  current = screen.id;
  // Screen content sits below the status bar. Popups are NOT offset: they use
  // full display coordinates and may cover the bar.
  const barTop = statusBarHeight(gui.statusBar);
  const bar = gui.statusBar
    ? renderStatusBar(gui.statusBar, values, { fontStyles: gui.fontStyles, glyphs, screenContent, mediaUrl })
    : "";
  panel.innerHTML = bar
    + `<div class="screenLayer" style="position:absolute;left:0;right:0;top:${barTop}px;bottom:0">`
    + renderScreen(screen, values, { fontStyles: gui.fontStyles, glyphs, screenContent, mediaUrl })
    + `</div>`
    + popupHtml();
  $("screenName").textContent = `screen: ${screen.id}${popup ? ` + popup ${popup.id}` : ""}`;
  if (screensSel.value !== screen.id) screensSel.value = screen.id;
}

function popupHtml(): string {
  if (!popup || !gui) return "";
  const el = gui.popups.find((p) => p.id === popup!.id);
  if (!el) return "";
  return `<div class="popupLayer">${renderPopup(el, values, { fontStyles: gui.fontStyles, glyphs, screenContent, mediaUrl, popupText: popup.text })}</div>`;
}

/** Show a popupStyle over the current screen, for `dwell` ms if given (ShowPopup's third param). */
function showPopup(id: string, dwell?: string, text?: string) {
  if (popup?.until) clearTimeout(popup.until);
  const ms = parseFloat(dwell ?? "");
  popup = { id, text };
  if (Number.isFinite(ms) && ms > 0) {
    popup.until = setTimeout(() => { popup = null; render(); }, ms);
  }
  render();
  log(`popup ${id}${Number.isFinite(ms) && ms > 0 ? ` (${ms}ms)` : ""}`);
}

function hidePopup() {
  if (popup?.until) clearTimeout(popup.until);
  popup = null;
  render();
}

/**
 * Fire a whole tap (see pickEvents). `fromPanel`: from the display rather than
 * a hard key, which decides whether a screen change ends the directory visit.
 */
async function fireAll(events: GuiEvent[], fromPanel = false) {
  const withinDirectory = fromPanel && listStack.length > 0;
  for (const ev of pickEvents(events)) await dispatch(ev, withinDirectory);
}

/**
 * Fetch one window and merge it into the frame it was requested for.
 * Cancellation is per FRAME, so fetches within a frame do not abort each other;
 * `requested` stops an offset being fetched twice.
 */
async function fetchWindow(frame: ListFrame, offset: number) {
  if (frame.requested.has(offset)) return;
  frame.requested.add(offset);
  try {
    const page = parseListContent(await backend.browse(
      { browseUri: frame.browseUri, offset, limit: PAGE_SIZE }, frame.abort.signal));
    // A slow page must not land in a list the user already left.
    if (topFrame() !== frame) return;
    frame.state = mergeWindow(frame.state, page);
    frame.header ??= page.header;
    if (page.header) frame.title = headerTitle(page.header) ?? frame.title;
    render();
    log(`list ${frame.title}: ${renderedRows(frame.state).length}/${frame.state.listLength}`);
  } catch (e) {
    // Let a failed window be retried; a cancelled one is deliberate.
    frame.requested.delete(offset);
    if ((e as Error).name === "AbortError") return;
    log(`browse ${frame.browseUri} failed: ${(e as Error).message}`, "err");
  }
}

/** The list's own title, from the header's centred textView. */
function headerTitle(header: GuiElement): string | undefined {
  return header.children.find((c) => c.tag === "textView" && c.attrs.text)?.attrs.text;
}

let tailObserver: IntersectionObserver | null = null;

/** Fetch the next window when the last row scrolls into view. */
function observeTail(scroller: HTMLElement) {
  tailObserver?.disconnect();
  const frame = topFrame();
  if (!frame) return;
  const last = scroller.lastElementChild;
  if (!last) return;
  tailObserver = new IntersectionObserver(async (entries) => {
    if (!entries.some((e) => e.isIntersecting) || paging) return;
    const next = nextOffset(frame.state, PAGE_SIZE);
    if (next === null || topFrame() !== frame) return;
    paging = true;
    try { await fetchWindow(frame, next); } finally { paging = false; }
  }, { root: scroller, rootMargin: "200px" });
  tailObserver.observe(last);
}

function pushList(browseUri: string, title: string) {
  const frame: ListFrame = {
    browseUri, title, scrollTop: 0, state: emptyListState(),
    abort: new AbortController(), requested: new Set(),
  };
  listStack.push(frame);
  render();
  fetchWindow(frame, 0);
}

/**
 * Go back one directory level, and tell the controller (/directory/listback):
 * row ids are relative to its current list, so a local-only pop would leave
 * the next tap resolving against the wrong list. listback answers 500 at the
 * root; that is expected.
 */
async function popList() {
  listStack.pop()?.abort.abort();
  tailObserver?.disconnect();
  // Popped the last frame: return to the directory's origin, not `current`
  // (which may be About, re-creating the loop directoryOrigin avoids).
  if (!listStack.length && directoryOrigin !== null) {
    current = directoryOrigin;
    directoryOrigin = null;
    log(`list closed, back to ${current}`);
  }
  render();
  try {
    await backend.listback();
  } catch (e) {
    log(`listback failed: ${(e as Error).message}`, "err");
  }
}

function exitList() {
  for (const f of listStack) f.abort.abort();
  tailObserver?.disconnect();
  listStack = [];
  render();
}

/**
 * Re-read the level we are ON with `mode=reload`, without navigating again.
 *
 * A numeric browseUri is a relative STEP ("first child of where we are"), so
 * browsing it twice answers 500. Rows are kept until replacements arrive.
 */
async function reloadList() {
  const frame = topFrame();
  if (!frame) { log("reload: not in a list"); return; }
  try {
    const page = parseListContent(await backend.browse(
      { browseUri: frame.browseUri, offset: 0, limit: PAGE_SIZE, mode: "reload" },
      frame.abort.signal));
    if (topFrame() !== frame) return;
    frame.state = mergeWindow(emptyListState(), page);
    frame.requested = new Set([0]);
    if (page.header) frame.header = page.header;
    const title = page.header ? headerTitle(page.header) : undefined;
    if (title) frame.title = title;
    render();
    log(`list reloaded: ${frame.title}`);
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
    // Keep showing what we have: a stale list beats a blank screen.
    log(`list reload failed, keeping current rows: ${(e as Error).message}`, "err");
  }
}

/**
 * Bind this remote to a room, then load the GUI it unlocks. gui_xml is a 500
 * until a room is bound, and for a moment after; loadGui is retried.
 */
async function bindRoom(roomId: string) {
  log(`binding to room ${roomId}…`);
  try {
    await backend.setupRoom(roomId);
  } catch (e) {
    log(`room binding failed: ${(e as Error).message}`, "err");
    return;
  }
  log(`bound to room ${roomId}`, "ok");
  exitList();
  // Success means a layout with screens came back.
  for (let attempt = 1; attempt <= 10; attempt++) {
    try { await loadGui(); } catch { /* keep retrying */ }
    if (gui?.screens.length) { await poll(); return; }
    await new Promise((r) => setTimeout(r, 500));
  }
  log("bound, but the controller served no layout — check the driver", "err");
}

async function dispatch(ev: GuiEvent, withinDirectory = false) {
  // An event can gate itself, e.g. the volume OSD with
  // hidden="[[hiddenWithoutActiveMedia]]"; the room command beside it still fires.
  if (ev.hidden) {
    const gate = resolveBindings(ev.hidden, values);
    if (gate === "1" || gate === "true") return;
  }
  switch (ev.callback) {
    case "TriggerAction": {
      const { command, params } = actionToCommand(ev.params[0] ?? "");
      if (!command) return;
      // UpdateGuiData, ListExit and ReloadList are client-side, not UDP commands.
      // UpdateGuiData writes a value locally, e.g. the title of the screen a
      // ChangeScreen beside it opens.
      if (command === "UpdateGuiData") {
        const [key, value] = params;
        if (key) values[key] = value ?? "";
        return;
      }
      // Sent with the back button's ChangeScreen when it LEAVES the directory.
      if (command === "ListExit") { exitList(); directoryOrigin = null; log("list exit"); return; }
      if (command === "ReloadList") { await reloadList(); return; }
      if (isLocalListCommand(command)) return;
      try {
        await backend.command(command, params);
        log(`UDP  ${command} ${params.join(" ")}`, "ok");
      } catch (e) {
        log(`UDP  ${command} failed: ${(e as Error).message}`, "err");
      }
      // Values often change as a result; poll promptly.
      setTimeout(poll, 250);
      break;
    }
    case "FTUEInteraction": {
      // Binding a room: the one FTUE step that reaches cerebellum.
      const setup = parseFtueSetup(ev);
      if (!setup) { log(`FTUE ignored: ${ev.params[0] ?? ""}`); break; }
      await bindRoom(setup.roomId);
      break;
    }
    case "ChangeScreen":
    case "ShowPopup": {
      const target = ev.params[0];
      const nav = parseListNav(ev);
      if (nav) {
        if (nav.kind === "pop") { popList(); log("list <- back"); }
        else {
          const uri = browseFromOrigin(nav.browseUri);
          pushList(uri, uri);
          log(`list -> ${uri}`);
        }
        break;
      }
      // A popupStyle draws OVER the current screen rather than replacing it.
      if (ev.callback === "ShowPopup" && gui?.popups.some((p) => p.id === target)) {
        showPopup(target, ev.params[2], ev.params[1]);
        break;
      }
      if (gui?.screens.some((s) => s.id === target)) {
        exitList();
        // Only a tap inside the directory keeps the visit alive (see directoryOrigin).
        if (!withinDirectory) directoryOrigin = null;
        current = target;
        render();
        log(`screen -> ${target}`);
      }
      else log(`screen ${target} not in layout`, "err");
      break;
    }
    case "HidePopup":
      hidePopup(); break;

    // Re-fetch the layout (offered on the About screen).
    case "ReloadGUI":
      log("reloading gui_xml");
      await loadGui();
      break;

    // These act on the remote HARDWARE itself; nothing to do here.
    case "PowerOff":
    case "CheckForTr2Upgrade":
    case "PlaySnake":
      log(`${ev.callback}: acts on the remote itself, nothing to emulate`);
      hidePopup();
      break;

    default:
      log(`unhandled callback ${ev.callback}`);
  }
}

panel.addEventListener("click", (e) => {
  // A swipe ends in a click; do not also press what it started on.
  if (swallowClick) { swallowClick = false; return; }
  const host = (e.target as HTMLElement).closest("[data-events]") as HTMLElement | null;
  if (!host) return;
  const events: GuiEvent[] = JSON.parse(host.dataset.events ?? "[]");
  fireAll(events, true);
});

// Screen paging: slide events live on the <screen>, so listen on the panel.
let swipeStart: { x: number; y: number; t: number } | null = null;
let swallowClick = false;

panel.addEventListener("pointerdown", (e) => {
  swipeStart = { x: e.clientX, y: e.clientY, t: performance.now() };
});

panel.addEventListener("pointerup", (e) => {
  const start = swipeStart;
  swipeStart = null;
  if (!start || !gui) return;
  // Inside a directory the gesture belongs to the list's own scrolling.
  if (listStack.length) return;

  const dir = detectSwipe(e.clientX - start.x, e.clientY - start.y, performance.now() - start.t);
  if (!dir) return;

  const screen = gui.screens.find((sc) => sc.id === current);
  const events = (screen?.events ?? []).filter((ev) => ev.type === swipeEventTag(dir));
  if (!events.length) return;

  swallowClick = true;
  log(`swipe ${dir}`);
  fireAll(events);
});

// scrollBar rows carry `SetLevel␞<itemId>␞`; the remote appends the value.
panel.addEventListener("change", (e) => {
  const input = e.target as HTMLInputElement;
  if (input.type !== "range") return;
  const host = input.closest("[data-events]") as HTMLElement | null;
  if (!host) return;
  const events: GuiEvent[] = JSON.parse(host.dataset.events ?? "[]");
  const ev = events.find((x) => x.type === "onValueChange");
  if (!ev) return;
  dispatch({ ...ev, params: [`${ev.params[0] ?? ""}${input.value}`] });
});

/** Drive one hardware key: pointer edges and a tick into createKeyDriver (src/gui/keypad.ts). */
function bindKey(b: HTMLButtonElement, key: KeypadKey) {
  const driver = createKeyDriver(key, {
    now: () => performance.now(),
    fire: (phase) => fireAll(eventsForPhase(key, phase)),
  });
  let ticker: ReturnType<typeof setInterval> | undefined;

  const stop = () => { clearInterval(ticker); ticker = undefined; };

  b.addEventListener("pointerdown", (e) => {
    if (!key.events.length) { log(`${key.id}: no event`); return; }
    // Keep receiving the pointerup even if the finger slides off the button.
    b.setPointerCapture?.(e.pointerId);
    driver.press();
    stop();
    ticker = setInterval(() => {
      driver.tick();
      // The failsafe can release the key without a pointerup.
      if (!driver.isDown) stop();
    }, KEY_TICK_MS);
  });

  const up = () => { stop(); driver.release(); };
  b.addEventListener("pointerup", up);
  b.addEventListener("pointercancel", up);
}

async function loadGui() {
  const xml = await backend.gui();
  gui = parseGui(xml);
  // Options built via the DOM, not innerHTML: screen ids are controller data.
  screensSel.replaceChildren(...gui.screens.map((s) => new Option(s.id, s.id)));
  screensSel.onchange = () => { current = screensSel.value; render(); };

  $("keypad").innerHTML = "";
  for (const key of gui.keypad) {
    const b = document.createElement("button");
    b.textContent = KEY_LABELS[key.id] ?? key.id;
    // Unknown key ids go in the spare row.
    const area = KEY_AREAS[key.id];
    if (area) b.style.gridArea = area; else b.className = "extra";
    const t = keyTiming(key);
    b.title = `${key.id} (${key.code}) — hold ${t.longPressDelay}ms, repeat ${t.repeat}ms`;
    bindKey(b, key);
    $("keypad").appendChild(b);
  }
  log(`gui loaded: ${gui.screens.length} screens, ${gui.keypad.length} keys`, "ok");
  // The keys now take height; refit.
  fitPanel();
  render();
}

/** Rows the controller pushed for the list on screen; see replaceRows. */
function applyRowUpdates(xml: string) {
  if (!/<listContent[\s>]/.test(xml)) return;
  const frame = topFrame();
  if (!frame) return;
  const rows = parseListContent(xml).rows;
  if (!rows.length) return;
  const next = replaceRows(frame.state, rows);
  // Same object: nothing matched (a push for some other list).
  if (next === frame.state) return;
  frame.state = next;
  log(`list rows updated: ${rows.map((r) => r.attrs.id ?? "?").join(", ")}`);
}

/** Obey the controller's push actions (src/gui/pushAction.ts), from poll and push alike. */
function applyPushActions(actions: { callback: string; params: string[] }[]) {
  for (const pa of actions) {
    const intent = pushIntent(pa);
    switch (intent.kind) {
      case "screen":
        // Leave the list too: it draws over the screen, so setting `current`
        // alone would be invisible (e.g. after starting a station).
        exitList();
        directoryOrigin = null;
        current = intent.screenId;
        log(`push: screen -> ${intent.screenId}`);
        break;
      case "popup":
        showPopup(intent.id, intent.dwellMs === undefined ? undefined : String(intent.dwellMs), intent.text);
        break;
      case "selectRoom":
        // "This remote has no room": show the room list, as the hardware does.
        if (!listStack.length) {
          log("push: controller wants a room — opening the room list");
          pushList("ROOM_LIST", "Rooms");
        }
        break;
      case "reloadList":
        void reloadList();
        break;
      default:
        log(`push: unhandled ${intent.callback}`);
    }
  }
}

async function poll() {
  try {
    const data = parseGuiData(await backend.guidata());
    values = data.values;
    // A full poll replaces screenContent: an empty block means playback stopped.
    screenContent = data.screenContent;
    applyPushActions(data.pushActions);
    render();
    setStatus(`live · ${Object.keys(values).length} values${data.version ? ` · ${data.version}` : ""}`);
  } catch (e) {
    // 401/409: the pairing is no longer accepted. Report it; do not reset
    // automatically, which could discard a room binding.
    const status = e instanceof BackendError ? e.status : 0;
    if (status === 401 || status === 409) {
      setStatus(`controller rejected this pairing (${status}) — use Change controller`, false);
      return;
    }
    setStatus(`poll failed: ${(e as Error).message}`, false);
  }
}

/** Subscribe to push updates, the primary update path (a GUI reload arrives only here). */
function subscribePush() {
  unsubscribePush?.();
  unsubscribePush = backend.subscribePush({
    guidata(xml) {
      const data = parseGuiData(xml);
      values = { ...values, ...data.values };
      // A push carries only what changed, so keep screens it did not mention.
      screenContent = { ...screenContent, ...data.screenContent };
      applyRowUpdates(xml);
      applyPushActions(data.pushActions);
      render();
    },
    reload() {
      log("push: gui reload requested", "ok");
      loadGui().catch((err) => log(err.message, "err"));
    },
    // Reported by whoever bound the socket, not assumed here.
    status(up, detail) {
      if (up) log("push channel connected", "ok");
      else log(`push channel down${detail ? `: ${detail}` : ""} — updates will lag`, "err");
    },
  });
}

/**
 * First run: discover controllers. Manual entry is for another subnet or a
 * network that blocks multicast.
 */
async function chooseController(): Promise<void> {
  setStatus("searching for controllers…", true);
  panel.innerHTML = `<div class="setup">
    <h2>Choose your controller</h2>
    <p id="setupHint">Searching the network…</p>
    <div id="found"></div>
    <div class="manual">
      <input id="manualHost" placeholder="or type an address" size="18">
      <button id="manualGo">Connect</button>
    </div>
  </div>`;

  const connect = async (h: string) => {
    setStatus(`connecting to ${h}…`, true);
    $("setupHint").textContent = `Pairing with ${h}…`;
    try {
      await backend.connect(h);
    } catch (e) {
      $("setupHint").textContent = `Could not connect to ${h}: ${(e as Error).message}`;
      setStatus("not connected", false);
      return;
    }
    log(`connected to ${h}`, "ok");
    // Paired but failed to load: say so rather than leave the picker up.
    try {
      await start();
    } catch (e) {
      const message = (e as Error).message;
      $("setupHint").textContent = `Paired with ${h}, but loading it failed: ${message}`;
      setStatus(`paired, but not loaded: ${message}`, false);
      log(`start failed: ${message}`, "err");
    }
  };

  $("manualGo").onclick = () => {
    const h = ($("manualHost") as HTMLInputElement).value.trim();
    if (h) void connect(h);
  };

  const found = await backend.discover();

  const list = $("found");
  if (!found.length) {
    $("setupHint").textContent = "No controllers answered. Enter the address instead.";
    return;
  }
  $("setupHint").textContent = found.length === 1
    ? "Found one controller."
    : `Found ${found.length} controllers.`;
  list.innerHTML = "";
  for (const c of found) {
    // textContent, never innerHTML: `name` is arbitrary text from anyone on
    // the network (the SSDP USN).
    const b = document.createElement("button");
    b.className = "controller";
    const addr = document.createElement("strong");
    addr.textContent = c.host;
    b.appendChild(addr);
    if (c.name) {
      const sub = document.createElement("span");
      sub.textContent = c.name;
      b.appendChild(sub);
    }
    b.onclick = () => void connect(c.host);
    list.appendChild(b);
  }

  // One controller and nothing to choose between: just use it.
  if (found.length === 1) void connect(found[0].host);
}

/**
 * Start over: pick a controller, then a room. The room step is FORCED: the
 * binding lives on the controller, so re-pairing the same identity finds it
 * still bound. On Android the identity is kept (DirectBackend.reset).
 */
let forceRoomSetup = false;

async function resetToSetup(why: string) {
  log(`resetting: ${why}`, "err");
  stopPolling();
  forceRoomSetup = true;
  await backend.reset();
  gui = null;
  values = {};
  listStack = [];
  directoryOrigin = null;
  popup = null;
  $("keypad").innerHTML = "";
  screensSel.replaceChildren();
  await chooseController();
}

/** Everything that needs a paired controller. */
async function start() {
  const status = await backend.status();
  setStatus(`${status.host} · remote ${status.remoteId}`);
  if (status.note) log(status.note, "err");

  // Non-fatal: without glyphs icons draw their codepoint.
  try {
    glyphs = await backend.glyphs();
    const n = Object.keys(glyphs?.symbol ?? {}).length;
    log(`glyphs: ${n} from controller`, "ok");
  } catch (e) {
    log(`glyphs: unavailable, icons will not draw (${(e as Error).message})`, "err");
  }

  // No room bound: gui_xml is a 500 and guidata carries SelectRoom. Carry on
  // to the poll, which opens the room list.
  try {
    await loadGui();
  } catch (e) {
    if (!(e instanceof BackendError) || e.status !== 500) throw e;
    log("no room bound yet — asking the controller which rooms it has");
  }

  // After a reset, show the room list even if a room is still bound.
  if (forceRoomSetup) {
    forceRoomSetup = false;
    log("choose a room to finish setting up");
    pushList("ROOM_LIST", "Rooms");
  }
  await poll();
  subscribePush();
  // Slow reconciliation poll for anything the push channel missed; held so
  // a reset can stop it.
  pollTimer = setInterval(poll, 10000);
}

/**
 * Retry an image the controller has not finished generating (it answers
 * NOT_FOUND first; see src/gui/mediaUrl.ts). Only Android loads images
 * directly; the bridge retries server-side. Capture phase: <img> `error` does
 * not bubble.
 */
const MEDIA_RETRIES = 6;
const MEDIA_RETRY_MS = 500;

function retryLazyImages() {
  panel.addEventListener("error", (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement)) return;
    const tries = Number(img.dataset.retry ?? "0");
    if (tries >= MEDIA_RETRIES) return;
    img.dataset.retry = String(tries + 1);
    // A distinct URL each time: the NOT_FOUND answer is a cacheable 200.
    const base = img.src.split("?_r=")[0];
    setTimeout(() => { img.src = `${base}?_r=${tries + 1}`; }, MEDIA_RETRY_MS * (tries + 1));
  }, true);
}

/** Send unhandled errors to the Activity pane: a phone has no console. */
function reportSilentFailures() {
  window.addEventListener("unhandledrejection", (e) => {
    const reason = e.reason as Error | undefined;
    log(`unhandled: ${reason?.message ?? String(e.reason)}`, "err");
  });
  window.addEventListener("error", (e) => log(`error: ${e.message}`, "err"));
}

/**
 * Wire the page's own controls. Not part of start(), which needs a paired
 * controller: these must work on the setup screen and after a failed start.
 */
function wireChrome() {
  reportSilentFailures();
  retryLazyImages();
  const build = $("build");
  if (build) build.textContent = `Field Navigator ${APP_VERSION}${isNative() ? " · android" : ""}`;
  log(`Field Navigator ${APP_VERSION}${isNative() ? " (android)" : ""}`);

  $("forget").onclick = () => void resetToSetup("you asked to change controller");
  $("refresh").onclick = () => loadGui().catch((e) => log(e.message, "err"));
  // ROOM_LIST is the one directory reachable without a room binding.
  $("browse").onclick = () => pushList("ROOM_LIST", "Rooms");
  const tools = $("tools");
  tools.onclick = () => {
    const open = document.body.classList.toggle("tools");
    tools.setAttribute("aria-expanded", String(open));
    tools.textContent = open ? "Remote" : "Tools";
    fitPanel();
  };
  fitPanel();
  // Some browsers fire only one of these; iOS reports the new size late.
  window.addEventListener("resize", fitPanel);
  window.addEventListener("orientationchange", () => setTimeout(fitPanel, 150));
  // The header can wrap after the first fit and steal height; refit on resize.
  const header = document.querySelector("header");
  if (header && "ResizeObserver" in window) new ResizeObserver(() => fitPanel()).observe(header);
}

async function main() {
  wireChrome();
  const status = await backend.status();
  if (!status.connected) {
    // A stored pairing but no connection: the controller did not answer.
    if (status.paired && status.host) {
      log(`could not reach ${status.host} — pick a controller, or use Change controller to forget it`, "err");
    }
    return chooseController();
  }
  return start();
}

main().catch((e) => { setStatus(e.message, false); log(e.message, "err"); });
