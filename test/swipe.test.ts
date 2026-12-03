// Screen paging: layouts declare onSlideToLeft / onSlideToRight on <screen>.

import { test } from "node:test";
import assert from "node:assert/strict";

import { detectSwipe, swipeEventTag, MIN_SWIPE_VELOCITY } from "../src/gui/swipe.ts";
import { parseGui } from "../src/gui/guiModel.ts";

test("a brisk horizontal drag pages the screen", () => {
  assert.equal(detectSwipe(120, 10, 200), "right");   // 600 px/s
  assert.equal(detectSwipe(-120, 10, 200), "left");
});

// The minSwipeVelocity default is 300 px/s: a slow drag is a drag.
test("a slow drag is not a swipe", () => {
  assert.equal(detectSwipe(120, 10, 2000), null, "60 px/s");
  const justUnder = (MIN_SWIPE_VELOCITY - 20) * 0.2;
  assert.equal(detectSwipe(justUnder, 0, 200), null);
  const justOver = (MIN_SWIPE_VELOCITY + 20) * 0.2;
  assert.equal(detectSwipe(justOver, 0, 200), "right");
});

test("a mostly-vertical drag is a scroll, not a swipe", () => {
  assert.equal(detectSwipe(40, 200, 200), null);
  // Under "strict" the gesture must clearly favour the x axis.
  assert.equal(detectSwipe(120, 90, 200, "normal"), "right");
  assert.equal(detectSwipe(120, 90, 200, "strict"), null);
});

test("a tap is not a swipe", () => {
  assert.equal(detectSwipe(0, 0, 0), null, "zero duration has no velocity");
  assert.equal(detectSwipe(2, 1, 50), null);
});

test("the direction maps to the event the layout declares", () => {
  assert.equal(swipeEventTag("right"), "onSlideToRight");
  assert.equal(swipeEventTag("left"), "onSlideToLeft");
});

// The shape these events arrive in from a layout.
test("screen-level slide events are parsed onto the screen", () => {
  const gui = parseGui(
    `<?xml version="1.0"?><doc><screen type="Custom" id="cable">` +
    `<onSlideToRight callback="ChangeScreen"><param>cable-100</param><param>1</param></onSlideToRight>` +
    `<onSlideToLeft callback="ChangeScreen"><param>cable-101</param><param>-1</param></onSlideToLeft>` +
    `</screen></doc>`,
  );
  const screen = gui.screens[0];
  const right = screen.events.find((e) => e.type === swipeEventTag("right"));
  assert.equal(right?.callback, "ChangeScreen");
  assert.equal(right?.params[0], "cable-100");
});
