// The TR2 bitmap font format. Layout guards run on synthetic fonts; set
// TR2_FONTS to a directory of fonts downloaded from a controller to also decode
// a real one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import { decodeFont } from "../src/gui/fontDecode.ts";

const FONT = process.env.TR2_FONTS ?? "";
const SYMBOL = `${FONT}/symbol/E000E0FF.font.gz`;

/** Build a font: header, 9-byte records, 2-byte-per-glyph aux array, packed bitmaps. */
function buildFont(specs: { cp: number; w: number; h: number; fill?: (x: number, y: number) => number }[]) {
  const count = specs.length;
  const tableStart = 0x18;
  const auxBase = tableStart + count * 9;
  const blobBase = auxBase + count * 2;
  const pixels = specs.reduce((n, s) => n + s.w * s.h, 0);
  const buf = Buffer.alloc(blobBase + pixels);

  buf.writeUInt16BE(4, 0x00);
  buf.writeUInt16BE(count, 0x02);
  buf.writeUInt16BE(tableStart, 0x0c);
  buf.writeUInt32BE(buf.length, 0x0e);
  buf.writeUInt32BE(auxBase, 0x12);

  let off = 0;
  specs.forEach((s, i) => {
    const o = tableStart + i * 9;
    buf.writeUInt16BE(s.cp, o);
    buf.writeUInt32BE(off, o + 2);
    buf[o + 6] = s.h;          // height first
    buf[o + 7] = s.w;
    buf[o + 8] = s.w + 4;
    for (let y = 0; y < s.h; y++) {
      for (let x = 0; x < s.w; x++) {
        buf[blobBase + off + y * s.w + x] = s.fill ? s.fill(x, y) : (y < s.h / 2 ? 255 : 0);
      }
    }
    off += s.w * s.h;
  });
  return buf;
}

test("decodes a synthetic font: codepoints, dimensions, advance, pixels", () => {
  const f = buildFont([{ cp: 0xe001, w: 4, h: 6 }, { cp: 0xe002, w: 3, h: 5 }]);
  const g = decodeFont(f);
  assert.equal(g.length, 2);
  assert.deepEqual(g.map((x) => x.cp), [0xe001, 0xe002]);
  assert.deepEqual(g.map((x) => [x.w, x.h]), [[4, 6], [3, 5]]);
  assert.equal(g[0].advance, 8);
  assert.equal(g[0].alpha.length, 24);
  assert.equal(g[1].alpha.length, 15);
  assert.equal(g[0].alpha[0], 255, "top row is ink in the synthetic fill");
});

// Real glyph tables are sparse and unsorted; assuming monotonic codepoints
// would drop glyphs.
test("out-of-order codepoints are preserved, not sorted or dropped", () => {
  const g = decodeFont(buildFont([
    { cp: 0xe00b, w: 2, h: 3 }, { cp: 0xe08d, w: 2, h: 3 }, { cp: 0xe00e, w: 2, h: 3 },
  ]));
  assert.deepEqual(g.map((x) => x.cp), [0xe00b, 0xe08d, 0xe00e]);
});

test("a truncated file is rejected rather than read past the end", () => {
  assert.throws(() => decodeFont(new Uint8Array(4)), /too short/);
});

// Skipping the aux array shifts every glyph by count*2 bytes; the last one
// then ends short of EOF. This is the guard that catches it.
test("a bitmap base that ignores the aux array is rejected", () => {
  const f = buildFont([{ cp: 0xe001, w: 4, h: 4 }, { cp: 0xe002, w: 4, h: 4 }]);
  f.writeUInt32BE(f.readUInt32BE(0x12) + 2, 0x12); // aux base no longer matches the table end
  assert.throws(() => decodeFont(f), /aux base/);
});

test("a file whose last glyph misses EOF is rejected", () => {
  const f = buildFont([{ cp: 0xe001, w: 4, h: 4 }]);
  const padded = Buffer.concat([f, Buffer.alloc(8)]);
  padded.writeUInt32BE(padded.length, 0x0e);
  assert.throws(() => decodeFont(padded), /last glyph ends at/);
});

// w*h is identical transposed, so only row coherence can catch a swap.
test("swapped height/width is detected", () => {
  // Left half ink, right half clear. At the true stride (8) rows are identical;
  // at 20 (20 mod 8 = 4) each row is the previous one's complement.
  const halves = (x: number) => (x < 4 ? 255 : 0);
  const f = buildFont([
    { cp: 0xe001, w: 8, h: 20, fill: halves },
    { cp: 0xe002, w: 8, h: 20, fill: halves },
  ]);
  // Swap the height/width bytes in every record.
  for (let i = 0; i < 2; i++) {
    const o = 0x18 + i * 9;
    const h = f[o + 6]; f[o + 6] = f[o + 7]; f[o + 7] = h;
  }
  assert.throws(() => decodeFont(f), /swapped/);
});

test("real symbol font decodes (skipped without TR2_FONTS)", { skip: !existsSync(SYMBOL) }, () => {
  const glyphs = decodeFont(gunzipSync(readFileSync(SYMBOL)));
  assert.ok(glyphs.length >= 100, `expected a full glyph set, got ${glyphs.length}`);
  assert.ok(glyphs.every((g) => g.w > 0 && g.h > 0), "every glyph has dimensions");
  assert.ok(glyphs.every((g) => g.alpha.length === g.w * g.h), "every bitmap is fully present");
  assert.ok(glyphs.some((g) => g.w !== g.h), "the set includes non-square glyphs");
  // Real icons are mostly transparent background.
  const first = glyphs[0];
  const zero = [...first.alpha].filter((v) => v === 0).length;
  assert.ok(zero > 0, "coverage map has transparent pixels");
});
