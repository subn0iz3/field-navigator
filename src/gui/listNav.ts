// Directory navigation and event dispatch order.
//
// ChangeScreen for a list carries four params:
//
//   ChangeScreen ␞ LIST ␞ <direction> ␞ <endpoint path> ␞ <browse identifier>
//
// For example:
//
//   LIST, 1,           /tr2/<id>/directory/browse, _watch&screen=0   a favourite
//   LIST, SLIDE_RIGHT, /tr2/<id>/directory/browse, 2                 a nested row
//   LIST, -1,          /tr2/<id>/directory/browse, (empty)           the back button
//
// Browse params[3], the IDENTIFIER, not params[2] (the endpoint). The
// direction, params[1], is numeric (1 / -1) or a transition name.

import type { GuiEvent } from "./guiModel";

export type ListNav =
  | { kind: "push"; browseUri: string }
  | { kind: "pop" }
  | null;

const BACKWARD = new Set(["-1", "SLIDE_LEFT"]);

/** Interpret an event as directory navigation, or null if it is not. */
export function parseListNav(ev: GuiEvent): ListNav {
  if (ev.callback !== "ChangeScreen" || ev.params[0] !== "LIST") return null;

  const direction = ev.params[1] ?? "";
  const browseUri = (ev.params[3] ?? "").trim();

  // An empty identifier is what the back button sends.
  if (BACKWARD.has(direction) || !browseUri) return { kind: "pop" };
  return { kind: "push", browseUri };
}

/**
 * The `&screen=<id>` return hint on a browse identifier ("the screen I am on",
 * e.g. `_sessions&screen=0`). The controller builds the list's back button from
 * it verbatim: `ChangeScreen,<id>,1` + `TriggerAction,ListExit`. See
 * directoryOrigin in web/app.ts for why we sometimes rewrite it.
 */
export function splitScreenHint(browseUri: string): { uri: string; screen: string } | null {
  const m = /^(.*)&screen=([^&]*)$/.exec(browseUri);
  return m ? { uri: m[1], screen: m[2] } : null;
}

/** Put a return hint back on an identifier that splitScreenHint took one off. */
export function withScreenHint(uri: string, screen: string): string {
  return `${uri}&screen=${screen}`;
}

/**
 * Which events a tap should fire, in order: ALL onClicks (one row may carry
 * `ListAction`, `UpdateGuiData` and `ChangeScreen` as one action), else the
 * onPress alone.
 */
export function pickEvents(events: GuiEvent[]): GuiEvent[] {
  const clicks = events.filter((e) => e.type === "onClick");
  if (clicks.length) return clicks;
  const press = events.find((e) => e.type === "onPress");
  if (press) return [press];
  return events.length ? [events[0]] : [];
}

/**
 * The FTUE room binding, or null. A room row's only action is
 * `FTUEInteraction,/tr2/<id>/setup/<roomId>`. The same callback also carries
 * bare verbs (`back`, `enter`), so only that path shape is accepted.
 */
export function parseFtueSetup(ev: GuiEvent): { path: string; roomId: string } | null {
  if (ev.callback !== "FTUEInteraction") return null;
  const path = (ev.params[0] ?? "").trim();
  const m = /^\/tr2\/\w+\/setup\/(\w+)$/.exec(path);
  return m ? { path, roomId: m[1] } : null;
}

/**
 * TriggerAction commands the CLIENT handles; they are not UDP commands.
 * `ReloadList` comes with the "Try again now" row shown while the system updates.
 */
const LOCAL_LIST_COMMANDS = new Set(["ListExit", "ReloadList"]);

export function isLocalListCommand(command: string): boolean {
  return LOCAL_LIST_COMMANDS.has(command);
}
