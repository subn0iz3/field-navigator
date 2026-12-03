// gui_xml -> typed model, and guidata_xml -> live value map.
//
// Layout shape:
//   <doc>
//     <keypadMapping><key id="POWER" code="#0001">…events…</key>…</keypadMapping>
//     <font .../>  <popupStyle .../>
//     <screen id="0" type="Custom" x y width height>
//        <header height="100">…</header>
//        <button x y width height backgroundColor activeBackgroundColor hidden>
//           <icon icoFont icoChar icoColor/> | <image contentId placeholder/>
//           | <textView text font textColor alignment/>
//           <onClick callback="…"><param>…</param></onClick>
//        </button>
//        <graphicElement type="HLine" …/>
//        <onSlideToLeft/onSlideToRight callback=…>
//     </screen>
//
// Two things make it live:
//   1. `[[key]]` placeholders in ANY attribute (text, contentId, hidden, …)
//      resolve against guidata_xml's <element key="…">value</element>.
//   2. Event params are RS(0x1E)-joined command strings for the UDP channel,
//      e.g. `RoomCommand␞PROGRAM_A`.

import { parseXml, findAll, type XmlNode } from "./xml";
import { RS } from "../protocol/constants";

export interface GuiEvent {
  /** onClick | onPress | onRelease | onLongPress | onSlideToLeft | … */
  type: string;
  /** ChangeScreen | TriggerAction | ShowPopup | HidePopup | PowerOff | … */
  callback: string;
  params: string[];
  /** A gate on the event itself, e.g. `hidden="[[hiddenWithoutActiveMedia]]"`. */
  hidden?: string;
}

export interface GuiElement {
  tag: string;
  attrs: Record<string, string>;
  children: GuiElement[];
  events: GuiEvent[];
}

export interface GuiScreen extends GuiElement {
  id: string;
}

export interface KeypadKey {
  id: string;
  /** Hardware code, e.g. "#0001" for POWER. */
  code: string;
  events: GuiEvent[];
  /** ms held before onLongPress fires; absent means the default. */
  longPressDelay?: number;
  /** ms between onLongPressRepeat events while held. */
  repeat?: number;
}

/**
 * A `<font-style>` from the layout, e.g.
 *   <font-style name="large" file="fontbold.ttf" size="32"/>
 * The .ttf files ship on the remote, not the controller, so `file` only picks
 * a weight.
 */
export interface FontStyle {
  name: string;
  file: string;
  size: number;
}

export interface Gui {
  screens: GuiScreen[];
  /**
   * `<popupStyle>` overlays (volume OSD, PowerOffConfirm, messages). Not
   * screens: they draw over the current one via ShowPopup/HidePopup.
   */
  popups: GuiScreen[];
  /** The status strip: a `<header>` at the TOP LEVEL of the document, outside every screen. */
  statusBar?: GuiElement;
  keypad: KeypadKey[];
  /** Every distinct `[[key]]` referenced by the layout. */
  bindingKeys: string[];
  fontStyles: Record<string, FontStyle>;
}

const EVENT_TAGS = new Set([
  "onClick", "onPress", "onRelease", "onLongPress", "onLongPressRepeat",
  // Fired by <scrollBar> in list rows.
  "onValueChange",
  "onSlideToLeft", "onSlideToRight", "onSlideToTop", "onSlideToBottom",
]);

const BINDING_RE = /\[\[([^\]]+)\]\]/g;

function toEvent(n: XmlNode): GuiEvent {
  const ev: GuiEvent = {
    type: n.tag,
    callback: n.attrs.callback ?? "",
    params: findAll(n, "param").map((p) => p.text),
  };
  if (n.attrs.hidden !== undefined) ev.hidden = n.attrs.hidden;
  return ev;
}

export function toElement(n: XmlNode): GuiElement {
  const events: GuiEvent[] = [];
  const children: GuiElement[] = [];
  for (const c of n.children) {
    if (EVENT_TAGS.has(c.tag)) events.push(toEvent(c));
    else if (c.tag !== "param") children.push(toElement(c));
  }
  return { tag: n.tag, attrs: n.attrs, children, events };
}

/** Collect every `[[key]]` referenced anywhere in the layout. */
export function collectBindingKeys(root: XmlNode): string[] {
  const keys = new Set<string>();
  const scan = (s: string) => {
    for (const m of s.matchAll(BINDING_RE)) keys.add(m[1]);
  };
  const visit = (n: XmlNode) => {
    for (const v of Object.values(n.attrs)) scan(v);
    if (n.text) scan(n.text);
    n.children.forEach(visit);
  };
  visit(root);
  return [...keys];
}

export function parseGui(xml: string): Gui {
  const doc = parseXml(xml);

  const screens: GuiScreen[] = findAll(doc, "screen").map((n) => ({
    ...toElement(n),
    id: n.attrs.id ?? "",
  }));

  // Direct child of <doc>, NOT findAll: every screen has its own <header> too,
  // and those belong to their screens.
  const statusBarNode = doc.children.find((c) => c.tag === "header");

  const popups: GuiScreen[] = findAll(doc, "popupStyle").map((n) => ({
    ...toElement(n),
    id: n.attrs.id ?? "",
  }));

  const num = (v: string | undefined) => {
    const n2 = parseFloat(v ?? "");
    return Number.isFinite(n2) ? n2 : undefined;
  };
  // Scoped to <keypadMapping>: a screen may carry its own <key> overrides
  // (the LIST screen rebinds HOME), which are not buttons. Those overrides are
  // not applied; the known one only adds a ListExit the client already does.
  const keypadRoot = findAll(doc, "keypadMapping")[0];
  const keypad: KeypadKey[] = (keypadRoot ? findAll(keypadRoot, "key") : []).map((n) => {
    const key: KeypadKey = {
      id: n.attrs.id ?? "",
      code: n.attrs.code ?? "",
      events: n.children.filter((c) => EVENT_TAGS.has(c.tag)).map(toEvent),
    };
    // Omitted when absent, so callers fall back to the remote's defaults.
    const delay = num(n.attrs.longPressDelay);
    const rep = num(n.attrs.repeat);
    if (delay !== undefined) key.longPressDelay = delay;
    if (rep !== undefined) key.repeat = rep;
    return key;
  });

  const fontStyles: Record<string, FontStyle> = {};
  for (const f of findAll(doc, "font-style")) {
    const name = f.attrs.name;
    if (!name) continue;
    fontStyles[name] = { name, file: f.attrs.file ?? "", size: parseFloat(f.attrs.size) || 16 };
  }

  const gui: Gui = { screens, popups, keypad, bindingKeys: collectBindingKeys(doc), fontStyles };
  if (statusBarNode) gui.statusBar = toElement(statusBarNode);
  return gui;
}

/**
 * guidata_xml -> { key: value }, plus the pushAction callbacks the controller
 * uses to change screen, show a popup or re-list.
 */
export interface GuiData {
  values: Record<string, string>;
  pushActions: { callback: string; params: string[] }[];
  /**
   * Whole ELEMENTS pushed for a named screen (`<screenContent id>`), keyed by
   * screen id. The home screen's now-playing panel arrives only here: gui_xml
   * declares `<screen id="active">` empty.
   */
  screenContent: Record<string, GuiElement[]>;
  version?: string;
  localTime?: string;
}

export function parseGuiData(xml: string): GuiData {
  const doc = parseXml(xml);
  const values: Record<string, string> = {};
  for (const el of findAll(doc, "element")) {
    const key = el.attrs.key;
    if (key) values[key] = el.text;
  }
  const pushActions = findAll(doc, "pushAction").map((p) => ({
    callback: p.attrs.callback ?? "",
    params: findAll(p, "param").map((x) => x.text),
  }));
  const screenContent: Record<string, GuiElement[]> = {};
  for (const sc of findAll(doc, "screenContent")) {
    const id = sc.attrs.id;
    if (!id) continue;
    screenContent[id] = sc.children
      .filter((c) => !EVENT_TAGS.has(c.tag) && c.tag !== "param")
      .map(toElement);
  }
  const version = findAll(doc, "version")[0]?.attrs.tr2version;
  const localTime = findAll(doc, "localTime")[0]?.text;
  return { values, pushActions, screenContent, version, localTime };
}

/** Substitute `[[key]]` from the live value map. Unknown keys resolve to "". */
export function resolveBindings(value: string, data: Record<string, string>): string {
  return value.replace(BINDING_RE, (_, key: string) => data[key] ?? "");
}

/**
 * Split a TriggerAction param into the UDP command + params.
 * The param arrives RS-joined, e.g. `RoomCommand␞PROGRAM_A` or
 * `SetLevel␞<itemId>␞<value>`, which is exactly the UDP frame's tail.
 */
export function actionToCommand(param: string): { command: string; params: string[] } {
  const [command, ...params] = param.split(RS);
  return { command, params };
}
