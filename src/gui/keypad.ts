// The hardware keypad: which events fire, and when.
//
// A physical key is not a click. `<key>` declares up to four separate event
// tags and the remote fires them at different moments:
//
//   onPress           the instant the key goes down
//   onLongPress       once, after it has been held longPressDelay ms
//   onLongPressRepeat every `repeat` ms thereafter, while still held
//   onRelease         when it comes back up
//
// A key that declares only some phases (POWER: onRelease and onLongPress)
// stays quiet for the rest. Pure; the timers live in web/app.ts.

import type { GuiEvent, KeypadKey } from "./guiModel";

export type KeyPhase = "press" | "release" | "longPress" | "longPressRepeat";

const PHASE_TAG: Record<KeyPhase, string> = {
  press: "onPress",
  release: "onRelease",
  longPress: "onLongPress",
  longPressRepeat: "onLongPressRepeat",
};

// Defaults for a <key> that omits these attributes. Most layouts set `repeat`
// but not `longPressDelay`, so DEFAULT_LONG_PRESS_MS governs most keys.

/** Hold time before onLongPress, for keys that do not set their own. */
export const DEFAULT_LONG_PRESS_MS = 500;

/** Interval between onLongPressRepeat events for a key with no `repeat`. */
export const DEFAULT_REPEAT_MS = 100;

export function keyTiming(key: KeypadKey): { longPressDelay: number; repeat: number } {
  return {
    longPressDelay: key.longPressDelay ?? DEFAULT_LONG_PRESS_MS,
    repeat: key.repeat ?? DEFAULT_REPEAT_MS,
  };
}

/** The events this key fires for one phase — empty if it declares none. */
export function eventsForPhase(key: KeypadKey, phase: KeyPhase): GuiEvent[] {
  const tag = PHASE_TAG[phase];
  return key.events.filter((e) => e.type === tag);
}

/** Does holding this key do anything beyond press/release? */
export function repeats(key: KeypadKey): boolean {
  return eventsForPhase(key, "longPressRepeat").length > 0;
}

/** A held key is force-released after this long, unless exempt. */
export const HOLD_FAILSAFE_MS = 8001;

/**
 * Keys exempt from the hold failsafe, as a mask on the key `code`: POWER, OK,
 * the arrows and the channel keys. Volume is not exempt.
 */
export const FAILSAFE_EXEMPT_MASK = 0xfc9;

/** `code="#0020"` -> 0x20. Absent or unparseable codes are never exempt. */
export function keyCode(key: KeypadKey): number {
  const n = parseInt((key.code ?? "").replace("#", ""), 16);
  return Number.isFinite(n) ? n : 0;
}

export interface KeyDriverHost {
  fire(phase: KeyPhase): void;
  /** Monotonic ms. Injected so the sequencing is testable without waiting. */
  now(): number;
}

/**
 * One key's state machine: press/release edges plus a periodic tick that owns
 * long-press and repeat timing.
 *
 *   - onLongPress fires once after `longPressDelay`, then onLongPressRepeat
 *     every `repeat` ms (never both on one tick).
 *   - A long press SUPPRESSES onRelease: held BACK sends press + longPress +
 *     repeats, tapped BACK sends press + release.
 *   - Past HOLD_FAILSAFE_MS a non-exempt key is force-released and goes quiet.
 */
export function createKeyDriver(key: KeypadKey, host: KeyDriverHost) {
  const { longPressDelay, repeat } = keyTiming(key);
  const exempt = (keyCode(key) & FAILSAFE_EXEMPT_MASK) !== 0;
  let down = false;
  let longPressFired = false;
  let since = 0;      // last event time, restarted by longPress and each repeat
  let pressedAt = 0;

  // A phase with no events is a no-op, but the long-press flag is still set, so
  // a key with no onLongPress still has its release suppressed once held.
  const emit = (phase: KeyPhase) => {
    if (eventsForPhase(key, phase).length) host.fire(phase);
  };

  const goUp = () => {
    down = false;
    if (!longPressFired) emit("release");
    longPressFired = false;
  };

  return {
    get isDown() { return down; },

    press() {
      if (down) return;
      down = true;
      longPressFired = false;
      since = pressedAt = host.now();
      emit("press");
    },

    release() {
      if (!down) return;
      goUp();
    },

    /** Call periodically while held; drives long press, repeat and failsafe. */
    tick() {
      if (!down) return;
      const now = host.now();

      if (!longPressFired) {
        if (now - since > longPressDelay) {
          longPressFired = true;
          since = now;
          emit("longPress");
          return;   // no repeat on the same tick as the long press
        }
      } else if (now - since > repeat) {
        since = now;
        emit("longPressRepeat");
      }

      if (!exempt && now - pressedAt > HOLD_FAILSAFE_MS) goUp();
    },
  };
}
