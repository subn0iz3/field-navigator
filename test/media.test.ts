// Media routing: a `contentId` is empty, a built-in filename, or an imagecache
// path. Only the last is fetched from the controller.

import { test } from "node:test";
import assert from "node:assert/strict";

import { planMedia, isLazyMiss, LAZY_MARKER } from "../src/gui/mediaUrl.ts";
import { renderScreen } from "../src/gui/renderHtml.ts";

const IMG = "http%3A%2F%2F192.0.2.10%2Fdriver%2Fcontrol4_neeo_remote%2Ficons%2Ffavorites%2Fcomfort_off.png";

test("an unset binding resolves to nothing to fetch", () => {
  assert.deepEqual(planMedia(""), { kind: "none" });
  assert.deepEqual(planMedia("   "), { kind: "none" });
  assert.deepEqual(planMedia(undefined), { kind: "none" });
});

// Built into the hardware remote and served by nobody; asking cerebellum
// yields a misleading 401.
test("a bare filename is a built-in asset, not a controller fetch", () => {
  assert.deepEqual(planMedia("mainMenu_withBadge.png"), { kind: "builtin", name: "mainMenu_withBadge.png" });
  assert.deepEqual(planMedia("wifiIcon.png"), { kind: "builtin", name: "wifiIcon.png" });
  assert.deepEqual(planMedia("list-placeholder-big.png"), { kind: "builtin", name: "list-placeholder-big.png" });
});

test("an imagecache path is fetched from the controller", () => {
  const p = planMedia(`v1/imagecache/getlazyresized/lz4/88/88/${IMG}`);
  assert.equal(p.kind, "controller");
  assert.ok(p.kind === "controller" && p.path.startsWith("/v1/imagecache/"), "leading slash added");
});

// A browser cannot decode lz4; any other format token yields a real PNG.
test("the lz4 format segment is swapped so the browser gets a PNG", () => {
  const p = planMedia(`v1/imagecache/getlazyresized/lz4/88/88/${IMG}`);
  assert.equal(
    p.kind === "controller" ? p.path : "",
    `/v1/imagecache/getlazyresized/raw/88/88/${IMG}`,
  );
});

test("a leading slash on the imagecache path is tolerated", () => {
  const a = planMedia(`v1/imagecache/getlazyresized/lz4/88/88/${IMG}`);
  const b = planMedia(`/v1/imagecache/getlazyresized/lz4/88/88/${IMG}`);
  assert.deepEqual(a, b);
});

// Album art uses `lz4-black` (lz4, matted onto black): match the prefix, not
// the exact token.
test("lz4 VARIANTS are swapped too, not just the bare token", () => {
  const p = planMedia(`v1/imagecache/getlazyresized/lz4-black/211/211/${IMG}`);
  assert.equal(p.kind, "controller");
  const path = (p as { path: string }).path;
  assert.ok(!/lz4/.test(path), `no lz4 left in ${path}`);
  assert.match(path, /\/getlazyresized\/raw\/211\/211\//);
});

// Built-in placeholders are Control4's files, not ours to redistribute: we
// draw our own for structural ones, and no lookalike for the branded badge.
test("built-in placeholders fall back to art of our own", () => {
  const render = (name: string) => renderScreen(
    { tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "image", attrs: { contentId: name, width: "84", height: "84" }, children: [], events: [] },
    ] },
    {},
  );

  const placeholder = render("list-placeholder-small.png");
  assert.match(placeholder, /<img src="data:image\/svg\+xml,/, "drawn, not left blank");
  assert.ok(!/\/media\?/.test(placeholder), "and asks the bridge for nothing");

  // The badge is a logo: stand in with a menu mark, keeping the badge dot
  // (state the layout switches on).
  const badge = render("mainMenu_withBadge.png");
  assert.match(badge, /<img src="data:image\/svg\+xml,/, "the button is not left empty");
  assert.match(decodeURIComponent(badge), /<circle[^>]*fill="#00b0f0"/, "badge dot kept");
  assert.ok(!/<circle[^>]*fill="#00b0f0"/.test(decodeURIComponent(render("mainMenu_withoutBadge.png"))),
    "and dropped when the layout asks for the plain one");

  // Anything with no substitute at all is still a neutral box, not a hole.
  const unknown = render("bootlogo.png");
  assert.ok(!/<img/.test(unknown), "nothing invented for an asset we do not stand in for");
  assert.match(unknown, /class="el image missing"/);
});

// The encoded source URL is the tail of the path and can itself contain "lz4";
// only the format SEGMENT may be rewritten.
test("only the format segment is rewritten, never the encoded source url", () => {
  const tricky = "http%3A%2F%2Fhost%2Flz4%2Flz4.png";
  const p = planMedia(`v1/imagecache/getlazyresized/lz4/88/88/${tricky}`);
  assert.equal(
    p.kind === "controller" ? p.path : "",
    `/v1/imagecache/getlazyresized/raw/88/88/${tricky}`,
    "the lz4 inside the source url must survive",
  );
});

test("a non-lz4 imagecache path passes through untouched", () => {
  const p = planMedia(`v1/imagecache/getlazyresized/raw/88/88/${IMG}`);
  assert.equal(p.kind === "controller" ? p.path : "", `/v1/imagecache/getlazyresized/raw/88/88/${IMG}`);
});

// Unfetchable assets get no <img>: re-rendering on every poll would otherwise
// fire a stream of guaranteed failures and show a broken-image icon.
test("the renderer emits no <img> for an unfetchable asset", () => {
  const builtin = renderScreen(
    { tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "image", attrs: { contentId: "bootlogo.png" }, children: [], events: [] },
    ] },
    {},
  );
  assert.ok(!/<img/.test(builtin), "no request for a built-in asset");
  assert.match(builtin, /built into the hardware remote/, "explains itself on hover");
  // A neutral box, not an empty div: a hole reads as broken.
  assert.match(builtin, /class="el image missing"/, "drawn as a placeholder, not a gap");

  const empty = renderScreen(
    { tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "image", attrs: { contentId: "[[playerArt]]" }, children: [], events: [] },
    ] },
    { playerArt: "" },
  );
  assert.ok(!/<img/.test(empty), "no request for an unset binding");
});

test("the renderer still emits <img> for a fetchable imagecache path", () => {
  const html = renderScreen(
    { tag: "screen", id: "0", attrs: {}, events: [], children: [
      { tag: "image", attrs: { contentId: "[[art]]", placeholder: "ph.png" }, children: [], events: [] },
    ] },
    { art: `v1/imagecache/getlazyresized/lz4/88/88/${IMG}` },
  );
  assert.match(html, /<img src="\/media\?contentId=/);
  assert.match(html, /alt="ph\.png"/);
});

// Non-lz4 resizes are generated on demand and answer NOT_FOUND as HTTP 200
// text/plain until ready, so the caller must retry.
test("the lazy-miss marker is recognised", () => {
  assert.equal(isLazyMiss("text/plain; charset=utf-8", Buffer.from(LAZY_MARKER)), true);
  assert.equal(isLazyMiss("image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47])), false);
  assert.equal(isLazyMiss("text/plain", Buffer.from("something else")), false);
  assert.equal(isLazyMiss(undefined, Buffer.from(LAZY_MARKER)), true, "content-type may be absent");
});
