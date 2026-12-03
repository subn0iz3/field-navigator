// The bridge's request guard (src/server/requestGuard.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { refusal, POST_ONLY } from "../src/server/requestGuard.ts";

const PORT = 8880;
const req = (pathname: string, method: string, headers: Record<string, string>) =>
  ({ pathname, method, headers });
const own = { host: "localhost:8880" };

test("guard: the page we served gets through, by any loopback name", () => {
  for (const host of ["localhost:8880", "127.0.0.1:8880", "[::1]:8880", "LOCALHOST:8880"]) {
    assert.equal(refusal(req("/api/gui", "GET", { host }), PORT), undefined, host);
  }
  assert.equal(refusal(req("/api/command", "POST", {
    ...own, origin: "http://localhost:8880", "sec-fetch-site": "same-origin",
  }), PORT), undefined);
  // A typed address or a bookmark.
  assert.equal(refusal(req("/", "GET", { ...own, "sec-fetch-site": "none" }), PORT), undefined);
});

test("guard: a rebound hostname is refused (DNS rebinding)", () => {
  assert.equal(refusal(req("/api/gui", "GET", { host: "attacker.example:8880" }), PORT)?.status, 403);
  assert.equal(refusal(req("/api/gui", "GET", { host: "192.0.2.10:8880" }), PORT)?.status, 403);
  assert.equal(refusal(req("/api/gui", "GET", { host: "localhost:9999" }), PORT)?.status, 403);
  assert.equal(refusal(req("/api/gui", "GET", {}), PORT)?.status, 403, "no Host at all");
});

test("guard: another site's requests are refused", () => {
  assert.equal(refusal(req("/api/command", "POST", {
    ...own, origin: "https://attacker.example",
  }), PORT)?.status, 403, "a cross-site form post or fetch");
  assert.equal(refusal(req("/api/command", "POST", { ...own, origin: "null" }), PORT)?.status, 403,
    "a sandboxed frame or a file:// page");
  assert.equal(refusal(req("/api/browse", "GET", { ...own, "sec-fetch-site": "cross-site" }), PORT)?.status, 403,
    "an <img> on another site");
  assert.equal(refusal(req("/api/browse", "GET", { ...own, "sec-fetch-site": "same-site" }), PORT)?.status, 403,
    "another port on localhost is another origin");
});

test("guard: anything that changes state is POST-only", () => {
  for (const path of POST_ONLY) {
    assert.equal(refusal(req(path, "GET", own), PORT)?.status, 405, path);
    assert.equal(refusal(req(path, "POST", own), PORT), undefined, path);
  }
  for (const path of ["/api/reset", "/api/connect", "/api/setup", "/api/command"]) {
    assert.ok(POST_ONLY.has(path), path);
  }
});
