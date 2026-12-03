// Swipe detection for screen paging. Slide events are declared on the
// `<screen>` itself:
//
//   <screen type="Custom" id="cable">
//     <onSlideToRight callback="ChangeScreen"><param>cable-100</param><param>1</param></onSlideToRight>
//     <onSlideToLeft  callback="ChangeScreen"><param>cable-101</param><param>-1</param></onSlideToLeft>
//
// <guiConfig> attributes, defaults used nearly everywhere:
//   minSwipeVelocity   default 300      (px/s)
//   slideTolerance     default "normal" ("normal" | "strict")
// The axis-dominance ratio for each tolerance is our own choice.

export type SwipeDirection = "left" | "right" | null;
export type SlideTolerance = "normal" | "strict";

/** `minSwipeVelocity` default, in px/s. */
export const MIN_SWIPE_VELOCITY = 300;

/** `slideTolerance` default. */
export const DEFAULT_SLIDE_TOLERANCE: SlideTolerance = "normal";

/** Ours, not the remote's: how much a swipe must favour the x axis. */
const DOMINANCE: Record<SlideTolerance, number> = { normal: 1, strict: 2 };

/**
 * Was that a page swipe, and which way?
 *
 * `dx`/`dy` are travel in px (dx > 0 = rightwards), `ms` the time it took.
 * A zero-duration event cannot have a velocity, so it is not a swipe.
 */
export function detectSwipe(
  dx: number,
  dy: number,
  ms: number,
  tolerance: SlideTolerance = DEFAULT_SLIDE_TOLERANCE,
): SwipeDirection {
  if (!(ms > 0)) return null;
  if (Math.abs(dx) <= Math.abs(dy) * DOMINANCE[tolerance]) return null;
  if (Math.abs(dx) / (ms / 1000) < MIN_SWIPE_VELOCITY) return null;
  return dx > 0 ? "right" : "left";
}

/** The event tag a swipe fires. */
export function swipeEventTag(dir: Exclude<SwipeDirection, null>): string {
  return dir === "right" ? "onSlideToRight" : "onSlideToLeft";
}
