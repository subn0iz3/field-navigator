// Where an <image contentId="..."> lives. Three shapes:
//
//   1. A bare filename, e.g. `mainMenu_withBadge.png`: built into the hardware
//      remote, served by no controller. See builtinAssets.ts.
//   2. `v1/imagecache/getlazyresized/lz4/88/88/<url-encoded source>`: served
//      by the controller on :3001.
//   3. Empty (an unset [[binding]]): nothing to fetch.
//
// For shape 2, `lz4` formats (incl. `lz4-black`) return compressed bytes
// (application/x-lzip) a browser cannot render, so the format segment is
// rewritten to get a PNG. A size not yet generated answers HTTP 200 text/plain
// `NOT_FOUND` until it is ready; callers must retry.

export type MediaPlan =
  | { kind: "none" }
  | { kind: "builtin"; name: string }
  | { kind: "controller"; path: string };

/** Body the imageservice returns, with HTTP 200, while a resize is pending. */
export const LAZY_MARKER = "NOT_FOUND";

/** Format segment we ask for instead of lz4, so the response is a plain PNG. */
const BROWSER_FORMAT = "raw";

const IMAGECACHE = "v1/imagecache/";
const BARE_FILE = /^[\w.\-]+\.(png|jpe?g|gif|webp)$/i;

export function planMedia(contentId: string | undefined): MediaPlan {
  const id = (contentId ?? "").trim();
  if (!id) return { kind: "none" };

  const normalized = id.replace(/^\/+/, "");

  if (normalized.startsWith(IMAGECACHE)) {
    return { kind: "controller", path: `/${rewriteFormat(normalized)}` };
  }
  if (BARE_FILE.test(normalized)) {
    return { kind: "builtin", name: normalized };
  }
  // Any other shape: pass through unchanged.
  return { kind: "controller", path: `/${normalized}` };
}

/**
 * Replace only the format SEGMENT of an imagecache path:
 *   v1/imagecache/<op>/<format>/<w>/<h>/<url-encoded source>
 * The encoded source is the tail and may itself contain "lz4", so a blind
 * string replace would corrupt it.
 */
function rewriteFormat(path: string): string {
  const seg = path.split("/");
  // ["v1","imagecache","getlazyresized","lz4","88","88", …source…]
  // Match the lz4 family (`lz4-black` too). Non-lz4 formats ignore the suffix,
  // so the whole segment is replaced.
  if (seg.length >= 4 && seg[3].toLowerCase().startsWith("lz4")) seg[3] = BROWSER_FORMAT;
  return seg.join("/");
}

/** Is this response the imageservice saying "not generated yet, ask again"? */
export function isLazyMiss(contentType: string | undefined, body: Uint8Array): boolean {
  if (contentType && !/text\/plain/i.test(contentType)) return false;
  if (body.length !== LAZY_MARKER.length) return false;
  return Buffer.from(body).toString("utf8") === LAZY_MARKER;
}
