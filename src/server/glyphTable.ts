// Turn the controller's .font.gz bytes into renderer-ready PNG masks (Node
// only: zlib). The format decode is in src/gui/fontDecode.ts; the Android build
// does the same in web/browserGlyphs.ts.

import { gunzipSync, deflateSync } from "node:zlib";
import { decodeFont, type GlyphTable } from "../gui/fontDecode";

// ---- minimal PNG encoder (grayscale + alpha, 8-bit) ------------------------

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** `alpha` is one byte per pixel; the glyph is painted white and masked by it. */
export function encodePng(width: number, height: number, alpha: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 4;   // color type 4 = grayscale + alpha
  ihdr[10] = 0;  // deflate
  ihdr[11] = 0;  // adaptive filtering
  ihdr[12] = 0;  // no interlace

  // Each scanline: filter byte 0, then (gray, alpha) pairs.
  const raw = Buffer.alloc(height * (1 + width * 2));
  let p = 0;
  for (let y = 0; y < height; y++) {
    raw[p++] = 0;
    for (let x = 0; x < width; x++) {
      raw[p++] = 0xff;
      raw[p++] = alpha[y * width + x];
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Gunzip a `<RANGE>.font.gz`, decode it, and encode every glyph as a PNG mask. */
export function buildGlyphTable(gz: Uint8Array): GlyphTable {
  const table: GlyphTable = {};
  for (const g of decodeFont(gunzipSync(gz))) {
    table[g.cp.toString(16).toUpperCase().padStart(4, "0")] = {
      w: g.w,
      h: g.h,
      advance: g.advance,
      uri: `data:image/png;base64,${encodePng(g.w, g.h, g.alpha).toString("base64")}`,
    };
  }
  return table;
}
