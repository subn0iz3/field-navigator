// The controller's icon fonts, decoded in the WebView (the Android build's
// counterpart of src/server/glyphTable.ts). DecompressionStream gunzips, a
// canvas produces each mask PNG; the decode is src/gui/fontDecode.ts.

import { decodeFont, type GlyphTable, type GlyphTables } from "../src/gui/fontDecode";
import { nativeHttp } from "../src/transport/nativeBridge";

const FONT_PATH = (style: string) => `/tr2assets/tr2fonts/${style}/E000E0FF.font.gz`;

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const buffer = bytes.slice().buffer as ArrayBuffer;
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** One glyph as a PNG data URL: white, carrying the glyph's alpha (used as a mask). */
function glyphUri(canvas: HTMLCanvasElement, w: number, h: number, alpha: Uint8Array): string {
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d context for glyph decoding");
  const image = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    image.data[i * 4] = 255;
    image.data[i * 4 + 1] = 255;
    image.data[i * 4 + 2] = 255;
    image.data[i * 4 + 3] = alpha[i];
  }
  ctx.putImageData(image, 0, 0);
  return canvas.toDataURL("image/png");
}

function buildTable(font: Uint8Array): GlyphTable {
  // One canvas, resized per glyph.
  const canvas = document.createElement("canvas");
  const table: GlyphTable = {};
  for (const g of decodeFont(font)) {
    table[g.cp.toString(16).toUpperCase().padStart(4, "0")] = {
      w: g.w,
      h: g.h,
      advance: g.advance,
      uri: glyphUri(canvas, g.w, g.h, g.alpha),
    };
  }
  return table;
}

/**
 * Fetch and decode both icon styles from the controller. A style that fails is
 * left empty; its icons fall back to their codepoint.
 */
export async function loadGlyphsFromController(host: string): Promise<GlyphTables> {
  const out: GlyphTables = { symbol: {}, smallsymbol: {} };
  for (const style of ["symbol", "smallsymbol"] as const) {
    try {
      const res = await nativeHttp("GET", `http://${host}:3001${FONT_PATH(style)}`, {});
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      out[style] = buildTable(await gunzip(res.body));
    } catch (e) {
      console.error(`glyphs: ${style} failed: ${(e as Error).message}`);
      out[style] = {};
    }
  }
  return out;
}
