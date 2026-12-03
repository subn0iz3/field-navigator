// `<pushAction callback="...">` in guidata: the controller asking the UI to
// act. Four callbacks are handled:
//
//   ChangeScreen  params[0] = screen id
//   ShowPopup     params[0] = popup id, [1] = text, [2] = dwell in ms
//   SelectRoom    no params: "this remote has no room, show the list"
//   ReloadList    no params
//
// DOM-free; web/app.ts turns an intent into a render.

export interface PushActionLike {
  callback: string;
  params: string[];
}

export type PushIntent =
  | { kind: "screen"; screenId: string }
  | { kind: "popup"; id: string; text?: string; dwellMs?: number }
  | { kind: "selectRoom" }
  | { kind: "reloadList" }
  | { kind: "unknown"; callback: string };

export function pushIntent(action: PushActionLike): PushIntent {
  const p = action.params ?? [];
  switch (action.callback) {
    case "ChangeScreen": {
      const screenId = (p[0] ?? "").trim();
      return screenId ? { kind: "screen", screenId } : { kind: "unknown", callback: action.callback };
    }
    case "ShowPopup": {
      const id = (p[0] ?? "").trim();
      if (!id) return { kind: "unknown", callback: action.callback };
      // params[1] fills the popupStyle's empty <message> element.
      const intent: PushIntent = { kind: "popup", id };
      const text = (p[1] ?? "").trim();
      if (text) intent.text = text;
      const dwell = parseFloat(p[2] ?? "");
      if (Number.isFinite(dwell) && dwell > 0) intent.dwellMs = dwell;
      return intent;
    }
    case "SelectRoom":
      return { kind: "selectRoom" };
    case "ReloadList":
      return { kind: "reloadList" };
    default:
      return { kind: "unknown", callback: action.callback };
  }
}
