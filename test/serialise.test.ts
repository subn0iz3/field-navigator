import test from "node:test";
import assert from "node:assert/strict";
import { serialiser } from "../src/server/serialise.ts";

// cerebellum 500s overlapping directory browses: never two in flight.
test("serialiser: work never overlaps", async () => {
  const run = serialiser();
  let active = 0;
  let maxActive = 0;
  const task = (ms: number) => async () => {
    maxActive = Math.max(maxActive, ++active);
    await new Promise((r) => setTimeout(r, ms));
    active--;
    return ms;
  };

  const results = await Promise.all([run(task(20)), run(task(1)), run(task(5))]);
  assert.equal(maxActive, 1, "only ever one at a time");
  assert.deepEqual(results, [20, 1, 5], "each caller gets its own result");
});

// A failed browse (a stale numeric id is a 500) must not wedge the queue.
test("serialiser: a rejection does not stop the queue", async () => {
  const run = serialiser();
  const order: string[] = [];

  const bad = run(async () => { order.push("bad"); throw new Error("HTTP 500"); });
  const good = run(async () => { order.push("good"); return "ok"; });

  await assert.rejects(bad, /HTTP 500/);
  assert.equal(await good, "ok", "the next request still runs");
  assert.deepEqual(order, ["bad", "good"], "and still in order");
});
