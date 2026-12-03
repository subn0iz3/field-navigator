// The remote's bitmap icon-font format: pure decode, no I/O. The controller
// serves the fonts at:
//
//   GET /tr2assets/tr2fonts/<style>/<RANGE>.font.gz
//
// Layout, big-endian. Caller supplies the GUNZIPPED bytes.
//
//   0x00  u16  version
//   0x02  u16  glyph count
//   0x04  u16  ascent / cell metrics
//   0x06  u16  ditto
//   0x08  u16  small constant
//   0x0a  u16  cell metric
//   0x0c  u16  offset of the glyph table (0x18)
//   0x0e  u32  total file size
//   0x12  u32  offset of the AUX array (not of the bitmaps)
//
//   0x18 + count*9   glyph table: u16 codepoint, u32 bitmap offset (relative
//                    to the blob base), u8 HEIGHT, u8 WIDTH, u8 advance
//   0x18 + count*9   AUX array: one u16 per glyph. The 0x12 field points here.
//   0x18 + count*11  bitmap blob: w*h bytes per glyph, 8-bit, uncompressed,
//                    unpadded. The byte IS coverage/alpha; 0 is transparent.
//
// Height precedes width, the blob starts after the aux array, and the table is
// not sorted by codepoint. assertLayout checks the layout on every decode.

/** A glyph ready for the renderer: a PNG mask plus its metrics. */
export interface SymbolGlyph {
  w: number;
  h: number;
  /** Horizontal advance from the font table; kept for faithful layout. */
  advance: number;
  /** Grayscale+alpha PNG, white painted through the coverage map. */
  uri: string;
}

/** Keyed by uppercase hex codepoint, matching gui_xml's icoChar ("#E00D"). */
export type GlyphTable = Record<string, SymbolGlyph>;

/** The two symbol styles gui_xml can name in `icoFont`. */
export interface GlyphTables {
  symbol: GlyphTable;
  smallsymbol: GlyphTable;
}

/** Look up a glyph by icoFont name and icoChar, tolerating a leading "#". */
export function findGlyphIn(
  tables: GlyphTables,
  icoFont: string | undefined,
  icoChar: string | undefined,
): SymbolGlyph | undefined {
  if (!icoChar) return undefined;
  const key = icoChar.replace("#", "").toUpperCase();
  return (icoFont === "smallsymbol" ? tables.smallsymbol : tables.symbol)[key];
}

export interface DecodedGlyph {
  /** Unicode codepoint, in the Private Use Area for symbol fonts. */
  cp: number;
  w: number;
  h: number;
  /** Horizontal advance from the font table. */
  advance: number;
  /** Offset of this glyph's bitmap within the blob. */
  off: number;
  /** w*h coverage bytes, row-major. */
  alpha: Uint8Array;
}

const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32 = (b: Uint8Array, o: number) =>
  ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

const TABLE_START = 0x18;
const RECORD_BYTES = 9;
const AUX_BYTES = 2;

export function decodeFont(bytes: Uint8Array): DecodedGlyph[] {
  if (bytes.length < TABLE_START) throw new Error(`font too short: ${bytes.length} bytes`);

  const count = u16(bytes, 0x02);
  const tableStart = u16(bytes, 0x0c);
  const auxBase = u32(bytes, 0x12);
  const blobBase = auxBase + count * AUX_BYTES;

  if (tableStart !== TABLE_START) {
    throw new Error(`unexpected table start 0x${tableStart.toString(16)}`);
  }
  if (tableStart + count * RECORD_BYTES !== auxBase) {
    throw new Error(`table end ${tableStart + count * RECORD_BYTES} != aux base ${auxBase}`);
  }

  const glyphs: DecodedGlyph[] = [];
  for (let i = 0; i < count; i++) {
    const o = tableStart + i * RECORD_BYTES;
    const h = bytes[o + 6];
    const w = bytes[o + 7];
    const off = u32(bytes, o + 2);
    glyphs.push({
      cp: u16(bytes, o),
      w, h,
      advance: bytes[o + 8],
      off,
      alpha: bytes.subarray(blobBase + off, blobBase + off + w * h),
    });
  }

  assertLayout(glyphs, blobBase, bytes.length);
  return glyphs;
}

function assertLayout(glyphs: DecodedGlyph[], blobBase: number, fileLength: number): void {
  if (!glyphs.length) return;

  // Glyphs are packed tight: each one's size is the gap to the next.
  for (let i = 0; i < glyphs.length - 1; i++) {
    const need = glyphs[i].w * glyphs[i].h;
    const got = glyphs[i + 1].off - glyphs[i].off;
    if (need !== got) {
      throw new Error(
        `glyph U+${glyphs[i].cp.toString(16)}: w*h=${need} but next offset is +${got}`,
      );
    }
  }

  // With the aux array skipped, the last glyph ends exactly at EOF.
  const last = glyphs[glyphs.length - 1];
  const end = blobBase + last.off + last.w * last.h;
  if (end !== fileLength) {
    throw new Error(`last glyph ends at ${end}, file is ${fileLength} (off by ${fileLength - end})`);
  }

  // Height/width order, which w*h cannot detect: a correctly strided bitmap is
  // more coherent row-to-row than a sheared one. Squares are skipped.
  let wrong = 0, tested = 0;
  for (const g of glyphs) {
    if (g.w === g.h || g.w < 2 || g.h < 2) continue;
    tested++;
    if (coherence(g.alpha, g.w, g.h) > coherence(g.alpha, g.h, g.w)) wrong++;
  }
  if (tested && wrong > tested / 2) {
    throw new Error(`height/width look swapped: ${wrong}/${tested} glyphs are more coherent transposed`);
  }
}

/** Mean absolute difference between vertically adjacent pixels. */
function coherence(px: Uint8Array, stride: number, rows: number): number {
  let sum = 0, n = 0;
  for (let y = 1; y < rows; y++) {
    for (let x = 0; x < stride; x++) {
      sum += Math.abs(px[y * stride + x] - px[(y - 1) * stride + x]);
      n++;
    }
  }
  return n ? sum / n : 0;
}
