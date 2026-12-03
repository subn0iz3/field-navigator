// GuiScreen -> HTML. Pure string output so it runs in Node (tests) and the
// browser (live UI) unchanged.
//
// The panel is a fixed 480x800 canvas of absolutely positioned elements, drawn
// as absolutely positioned divs.
//
// Colours are ARGB (`#AARRGGBB`), not CSS #RRGGBBAA: `#20FFFFFF` is 12%-alpha white.

import type { FontStyle, GuiElement, GuiScreen } from "./guiModel";
import { resolveBindings } from "./guiModel";
import type { ListPage } from "./listModel";
import { findGlyphIn, type GlyphTables } from "./fontDecode";
import { planMedia } from "./mediaUrl";
import { BUILTIN_ASSETS } from "./builtinAssets";

export interface RenderOptions {
  /** From gui_xml's <font-styles>. */
  fontStyles?: Record<string, FontStyle>;
  /** Glyphs decoded from the connected controller's fonts; without them an icon draws its raw codepoint. */
  glyphs?: GlyphTables;
  /** Text for a popup's empty `<message>` element: ShowPopup's second param. */
  popupText?: string;
  /** GuiData.screenContent, passed straight through. */
  screenContent?: Record<string, GuiElement[]>;
  /**
   * Where a controller-hosted `contentId` should point. Default: the bridge's
   * `/media` proxy. Android loads them directly (an <img> is not subject to CORS).
   */
  mediaUrl?: (contentId: string) => string;
}

const bridgeMedia = (contentId: string) => `/media?contentId=${encodeURIComponent(contentId)}`;

/** `#AARRGGBB` (or `#RRGGBB`) -> CSS rgba(). */
export function argbToCss(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const hex = v.replace("#", "").trim();
  // Hex digits only: the result lands in a style="" attribute, and this value
  // is controller-supplied (`"><svg` is six characters too).
  if (!/^(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(hex)) return undefined;
  if (hex.length === 8) {
    const a = parseInt(hex.slice(0, 2), 16) / 255;
    const r = parseInt(hex.slice(2, 4), 16);
    const g = parseInt(hex.slice(4, 6), 16);
    const b = parseInt(hex.slice(6, 8), 16);
    return `rgba(${r},${g},${b},${a.toFixed(3)})`;
  }
  if (hex.length === 6) return `#${hex}`;
  return undefined;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Fallback only, for a layout without <font-styles>.
const FALLBACK_FONT_SIZE: Record<string, string> = {
  small: "16px", normal: "26px", normallight: "26px",
  large: "32px", largelight: "32px", xlargelight: "54px",
  symbol: "58px", smallsymbol: "30px",
};

function fontCss(name: string | undefined, opts: RenderOptions): { size?: string; weight?: string } {
  if (!name) return {};
  const style = opts.fontStyles?.[name];
  if (style) {
    return {
      size: `${style.size}px`,
      weight: /bold/i.test(style.file) ? "700" : "400",
    };
  }
  return { size: FALLBACK_FONT_SIZE[name] };
}

const px = (v: string | undefined) => (v === undefined ? undefined : `${parseFloat(v) || 0}px`);

// Rows stack vertically; their children position against the row.
const ROW_TAGS = new Set(["listItem", "listButton", "listHeader"]);

// `screen` is deliberately NOT here: only NESTED screens reach styleFor, and
// they are positioned boxes their children are placed against.
const FLOW_TAGS = new Set(["header", "listContent", ...ROW_TAGS]);

function styleFor(el: GuiElement, data: Record<string, string>, opts: RenderOptions): string {
  const a = (k: string) => {
    const raw = el.attrs[k];
    return raw === undefined ? undefined : resolveBindings(raw, data);
  };
  const rules: string[] = [];
  const push = (k: string, v?: string) => { if (v) rules.push(`${k}:${v}`); };

  // Headers and list rows flow; everything else is absolute. Rows are
  // `relative` so their children's x/y resolve against the row.
  if (FLOW_TAGS.has(el.tag)) {
    if (ROW_TAGS.has(el.tag)) push("position", "relative");
  } else {
    push("position", "absolute");
    push("left", px(a("x")) ?? "0px");
    push("top", px(a("y")) ?? "0px");
  }
  push("width", px(a("width")));
  push("height", px(a("height")));
  push("background-color", argbToCss(a("backgroundColor")));
  push("color", argbToCss(a("textColor") ?? a("icoColor") ?? a("elementColor")));

  // Allowlist, not interpolation: `alignment` is project data landing in a
  // style="" attribute. PixelCenter is common and is drawn as center. An
  // element without the attribute is centred, as on the hardware.
  const align = a("alignment")?.toLowerCase() ?? "center";
  const ALIGN: Record<string, string> = {
    left: "flex-start", right: "flex-end", center: "center", pixelcenter: "center",
  };
  const justify = ALIGN[align];
  if (justify) {
    push("display", "flex");
    push("align-items", "center");
    push("justify-content", justify);
    push("text-align", justify === "center" ? "center" : justify === "flex-end" ? "right" : "left");
  }
  const font = fontCss(a("font") ?? a("icoFont"), opts);
  push("font-size", font.size);
  push("font-weight", font.weight);

  // `hidden` is frequently a [[binding]]; treat "1"/"true" as hidden.
  const hidden = a("hidden");
  if (hidden === "1" || hidden === "true") push("display", "none");

  // Any element may set edgeRadius, not only graphicElement.
  const radius = a("edgeRadius");
  if (radius && parseFloat(radius) > 0) push("border-radius", px(radius));

  // graphicElement fills from `elementColor`, not backgroundColor.
  if (el.tag === "graphicElement") {
    const type = a("type");
    if (type === "HLine") {
      push("background-color", argbToCss(a("elementColor")) ?? "#fff");
      push("height", px(a("height")) ?? "2px");
    } else if (type === "Rectangle") {
      push("background-color", argbToCss(a("elementColor")));
    }
  }
  return rules.join(";");
}

/**
 * An element's children, preferring screenContent pushed for it (which
 * replaces, not appends). See GuiData.screenContent.
 */
function childrenOf(el: GuiElement, opts: RenderOptions): GuiElement[] {
  if (el.tag !== "screen") return el.children;
  // `type="Clone"` shows the `source` screen's content (the home pages clone
  // the active region).
  const id = el.attrs.type === "Clone" ? el.attrs.source : el.attrs.id;
  const pushed = id ? opts.screenContent?.[id] : undefined;
  return pushed ?? el.children;
}

/** CSS drawing an image's `placeholder` (a built-in filename) behind it, from builtinAssets.ts. */
function placeholderStyle(placeholder: string): string {
  const plan = planMedia(placeholder);
  if (plan.kind !== "builtin") return "";
  const url = BUILTIN_ASSETS[plan.name];
  if (!url) return "";
  return `;background-image:url(${url});background-size:contain;`
    + `background-position:center;background-repeat:no-repeat`;
}

/** The action an element fires, serialized into data-* attributes for the client. */
function actionAttrs(el: GuiElement): string {
  if (!el.events.length) return "";
  // The client picks which events to fire (pickEvents).
  return ` data-events="${escapeHtml(JSON.stringify(el.events))}"`;
}

function renderElement(el: GuiElement, data: Record<string, string>, opts: RenderOptions): string {
  const style = styleFor(el, data, opts);
  const attrs = `${style ? ` style="${style}"` : ""}${actionAttrs(el)}`;
  // Escape the tag: it is controller-supplied and the XML parser accepts any
  // non-space run as a name, so `a"onload=alert(1)` would otherwise break out
  // of class="…". Assume the controller may be hostile.
  const cls = ` class="el ${escapeHtml(el.tag)}${el.events.length ? " interactive" : ""}"`;
  const bind = (k: string) => resolveBindings(el.attrs[k] ?? "", data);

  switch (el.tag) {
    case "textView": {
      // Inner span so overflow truncates from the right; centring an overlong
      // string would clip both ends.
      const text = bind("text");
      return `<div${cls}${attrs}><span class="t">${escapeHtml(text)}</span></div>`;
    }
    case "icon": {
      // icoFont/icoChar from the controller's bitmap fonts, painted as a mask
      // in the element's colour. Unknown codepoints fall back to the raw char.
      const ch = bind("icoChar").replace("#", "");
      const glyph = opts.glyphs && findGlyphIn(opts.glyphs, bind("icoFont"), ch);
      if (glyph) {
        return `<div${cls}${attrs} title="icon ${escapeHtml(ch)}">`
          + `<span class="glyph mask" style="-webkit-mask-image:url(${glyph.uri});`
          + `mask-image:url(${glyph.uri});width:${glyph.w}px;height:${glyph.h}px"></span></div>`;
      }
      // Strictly hex before it becomes a character reference: parseInt accepts
      // any string that merely STARTS with hex digits, markup included.
      const fallback = /^[0-9A-Fa-f]{1,6}$/.test(ch) ? `&#x${ch};` : "";
      return `<div${cls}${attrs} title="icon ${escapeHtml(ch)}"><span class="glyph">${fallback}</span></div>`;
    }
    case "image": {
      // Hardware indicators (battery, charging, radio) bind to `tr2.*` values
      // the remote fills in itself; the controller never sends them. Draw nothing.
      const deviceState = ["activeFrame", "hidden"]
        .some((k) => /\[\[tr2\./.test(el.attrs[k] ?? "") && !bind(k));
      if (deviceState) return `<div${cls}${attrs}></div>`;

      const src = bind("contentId");
      const placeholder = bind("placeholder");
      // Only emit an <img> for something fetchable.
      const plan = planMedia(src);
      if (plan.kind === "builtin") {
        // Our own substitute, where builtinAssets.ts has one.
        const substitute = BUILTIN_ASSETS[plan.name];
        if (substitute) {
          return `<div${cls}${attrs}><img src="${substitute}" alt="${escapeHtml(placeholder)}"></div>`;
        }
        // Otherwise a neutral box, which reads as absent rather than broken.
        return `<div${cls.slice(0, -1)} missing"${attrs} title="${escapeHtml(plan.name)} (built into the hardware remote)"></div>`;
      }
      if (plan.kind === "none") return `<div${cls}${attrs}></div>`;
      // Placeholder drawn BEHIND the image while it loads (which can take
      // seconds). One style attribute: a second would be ignored.
      const behind = placeholderStyle(placeholder);
      return `<div${cls} style="${style}${behind}"${actionAttrs(el)}>`
        + `<img src="${escapeHtml((opts.mediaUrl ?? bridgeMedia)(src))}" alt="${escapeHtml(placeholder)}" loading="lazy">`
        + `</div>`;
    }
    case "progressBar": {
      // `value` is a percentage; track = backgroundColor, fill = progressBarColor.
      const pct = Math.max(0, Math.min(100, parseFloat(bind("value")) || 0));
      const fill = argbToCss(bind("progressBarColor")) ?? "#fff";
      return `<div${cls}${attrs}><span class="fill" style="display:block;height:100%;`
        + `width:${pct}%;background-color:${fill};border-radius:inherit"></span></div>`;
    }
    case "guiClock": {
      // `clockType="rtc"` reads the device's own clock, so an empty binding
      // shows local time.
      const bound = bind("text");
      const text = bound || (bind("clockType") === "rtc"
        // 24-hour: a 12-hour string with AM/PM overflows the clock's box.
        ? new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })
        : "");
      return `<div${cls}${attrs}>${escapeHtml(text)}</div>`;
    }
    case "message":
      // Styled empty container in the layout; the text comes from ShowPopup.
      return `<div${cls}${attrs}>${escapeHtml(opts.popupText ?? "")}</div>`;
    case "dots": {
      // Page indicator: `noDots` dots, 1-based `activeDot` highlighted, `height`
      // is the diameter.
      const count = parseInt(bind("noDots"), 10);
      if (!Number.isFinite(count) || count < 1) return `<div${cls}${attrs}></div>`;
      const active = parseInt(bind("activeDot"), 10);
      const size = parseFloat(bind("height")) || 12;
      const on = argbToCss(bind("activeForegroundColor")) ?? "#fff";
      const off = argbToCss(bind("foregroundColor")) ?? "rgba(255,255,255,.35)";
      const dots = Array.from({ length: count }, (_, i) => {
        const isActive = i + 1 === active;
        return `<span class="dot${isActive ? " active" : ""}" style="width:${size}px;height:${size}px;`
          + `border-radius:50%;background-color:${isActive ? on : off}"></span>`;
      }).join("");
      return `<div${cls}${attrs}>${dots}</div>`;
    }
    case "scrollBar":
    // `sliderIncrementing` is the same control with a `step`.
    case "sliderIncrementing": {
      // The client appends the input's value to the SetLevel param.
      const value = bind("value") || "0";
      const min = bind("minValue") || "0";
      const max = bind("maxValue") || "100";
      const step = bind("step");
      return `<div${cls}${attrs}><input type="range" min="${escapeHtml(min)}" `
        + `max="${escapeHtml(max)}" value="${escapeHtml(value)}"`
        + `${step ? ` step="${escapeHtml(step)}"` : ""}></div>`;
    }
    case "graphicElement":
      return `<div${cls}${attrs}></div>`;
    default: {
      const inner = childrenOf(el, opts).map((c) => renderElement(c, data, opts)).join("");
      return `<div${cls}${attrs}>${inner}</div>`;
    }
  }
}

/**
 * A `<popupStyle>` overlay. Unlike a screen it carries its own box, so it is
 * rendered as an element rather than as a container.
 */
export function renderPopup(
  popup: GuiElement,
  data: Record<string, string> = {},
  opts: RenderOptions = {},
): string {
  return renderElement(popup, data, opts);
}

/** The status strip drawn above every screen (Gui.statusBar). */
export function renderStatusBar(
  bar: GuiElement,
  data: Record<string, string> = {},
  opts: RenderOptions = {},
): string {
  return renderElement(bar, data, opts);
}

/** Height the status bar occupies, so callers can offset the screen below it. */
export function statusBarHeight(bar: GuiElement | undefined): number {
  return bar ? parseFloat(bar.attrs.height ?? "") || 0 : 0;
}

/**
 * Render one screen's contents (the caller supplies the 480x800 frame). Children
 * other than the `<header>` are positioned relative to the area BELOW it.
 */
export function renderScreen(
  screen: GuiScreen,
  data: Record<string, string> = {},
  opts: RenderOptions = {},
): string {
  const kids = childrenOf(screen, opts);
  const header = kids.find((c) => c.tag === "header");
  const rest = kids.filter((c) => c !== header);
  const body = rest.map((c) => renderElement(c, data, opts)).join("");
  if (!header) return body;

  const top = parseFloat(header.attrs.height ?? "") || 0;
  return renderElement(header, data, opts)
    + `<div class="el content" style="position:absolute;left:0;right:0;top:${top}px;bottom:0">${body}</div>`;
}

/** Render a directory browse page: optional header, then the rows. */
export function renderList(
  page: ListPage,
  data: Record<string, string> = {},
  opts: RenderOptions = {},
): string {
  const header = page.header ? renderElement(page.header, data, opts) : "";
  const rows = page.rows
    .map((row) => renderElement(
      { tag: row.tag, attrs: row.attrs, children: row.children, events: row.events },
      data,
      opts,
    ))
    .join("");
  // Rows start BELOW the header, as in renderScreen.
  const top = page.header ? parseFloat(page.header.attrs.height ?? "") || 0 : 0;
  return `${header}<div class="el listContent" style="top:${top}px">${rows}</div>`;
}

/** Baseline stylesheet for the rendered panel. */
export const PANEL_CSS = `
/* The remote's display is 480x800; screens and full-screen popups use all of it. */
.panel { position:relative; width:480px; height:800px; background:#000; overflow:hidden;
         color:#fff; font-family:system-ui,-apple-system,sans-serif; font-size:16px; }
.panel .el { box-sizing:border-box; }
.panel .header { position:relative; width:100%; }
.panel .interactive { cursor:pointer; }
.panel .interactive:active { filter:brightness(1.6); }
.panel .icon { display:flex; align-items:center; justify-content:center; }
/* A textView's declared box is the constraint: text that does not fit is clipped, never spilled. */
/* One line: a textView's height fits one line of its font. <message> is the multi-line element. */
.panel .textView { overflow:hidden; }
.panel .textView .t { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:100%; }
.panel .glyph { font-family:"C4Symbol",monospace; font-size:26px; opacity:.9; }
/* Decoded glyph: a PNG mask painted in the element's colour, so icoColor applies. */
.panel .glyph.mask { display:block; opacity:1; background-color:currentColor;
                     -webkit-mask-repeat:no-repeat; mask-repeat:no-repeat;
                     -webkit-mask-position:center; mask-position:center;
                     -webkit-mask-size:contain; mask-size:contain; }
/* Centre the <img> in its box; object-fit only centres the picture inside the img. */
.panel .image { display:flex; align-items:center; justify-content:center; }
/* A built-in image we do not draw: faint, so it reads as absent rather than failed. */
.panel .image.missing { background:rgba(255,255,255,.05); border-radius:6px; }
.panel img { max-width:100%; max-height:100%; object-fit:contain; }
.panel .listContent { position:absolute; left:0; right:0; top:0; bottom:0;
                      overflow-y:auto; overflow-x:hidden; }
.panel .listItem, .panel .listButton, .panel .listHeader { width:100%; }
.panel .listButton { cursor:pointer; }
.panel .listButton:active { filter:brightness(1.6); }
.panel input[type=range] { width:100%; }
/* First run: the controller picker, before any layout exists to render. */
.panel .setup { padding:28px 22px; font-family:system-ui,-apple-system,sans-serif; }
.panel .setup h2 { font-size:22px; margin:0 0 6px; font-weight:600; }
.panel .setup p { color:#9b9ba3; font-size:14px; margin:0 0 18px; }
.panel .controller { display:block; width:100%; text-align:left; margin:0 0 8px;
  padding:12px 14px; border:1px solid #2a2a30; border-radius:8px; cursor:pointer;
  background:#141418; color:#e8e8ea; font-size:15px; }
.panel .controller:hover { background:#1c1c22; }
.panel .controller span { display:block; color:#8b8b93; font-size:12px; margin-top:2px;
  font-family:ui-monospace,monospace; }
.panel .manual { margin-top:18px; display:flex; gap:8px; }
.panel .manual input { flex:1; padding:10px; border-radius:8px; border:1px solid #2a2a30;
  background:#141418; color:#e8e8ea; font-size:14px; }
.panel .manual button, .panel .setup button.go { padding:10px 16px; border-radius:8px;
  border:1px solid #2a2a30; background:#242430; color:#e8e8ea; cursor:pointer; }
/* Popups draw over the screen. The layer is inert so the screen stays clickable; the popup's own children are not. */
.panel .popupLayer { position:absolute; inset:0; z-index:10; pointer-events:none; }
.panel .popupLayer .el { pointer-events:auto; }
.panel .progressBar { overflow:hidden; }
/* Global status strip: full width at the top, its children placed against it. */
.panel > .header { position:absolute; left:0; right:0; top:0; width:auto; }
/* Page indicator: no width in the layout, so it spans the panel and centres. */
.panel .dots { display:flex; align-items:center; justify-content:center; gap:8px;
               left:0; right:0; width:auto; }
`;
