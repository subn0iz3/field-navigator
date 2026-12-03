// UDP commands: the only way to send button/room presses to cerebellum (there
// is no HTTP command route), so a plain browser tab cannot send them.
//
//   ip <RS> command <RS> param0 <RS> param1 ... <RS> nonce <RS> <64-hex-sig>
//
//   - `ip` must equal the ip registered at pairing; it identifies the remote.
//   - signature = HMAC-SHA256(sharedSecret, every byte before the trailing
//     `<RS><sig>`), so the nonce is signed.
//
// gui_xml actions carry the same command strings, RS-joined, e.g.
//   RoomCommand <RS> <CMD> [<RS> press|release]
//   SetLevel    <RS> <itemId> <RS> <value>
//   ListAction  <RS> <verb>  <RS> <itemId>

import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha256";
import { RS, DEFAULT_NONCE } from "./constants";

const enc = new TextEncoder();

function sigHex(key: Uint8Array, payload: string): string {
  const mac = hmac(sha256, key, enc.encode(payload));
  // 32 bytes -> 64 hex chars.
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export interface CommandArgs {
  sharedSecret: Uint8Array;
  /** Remote's own IP; must match the pairing ip. */
  ip: string;
  /** e.g. "RoomCommand", "SetLevel", "ListAction". */
  command: string;
  /** Ordered command params. */
  params?: string[];
  nonce?: string;
}

/** Build the exact datagram string cerebellum expects. */
export function buildDatagram(args: CommandArgs): string {
  const nonce = args.nonce ?? DEFAULT_NONCE;
  const fields = [args.ip, args.command, ...(args.params ?? []), nonce];
  const payload = fields.join(RS); // everything that gets signed
  const sig = sigHex(args.sharedSecret, payload);
  return payload + RS + sig;
}

// Convenience builders for the common actions.
export const cmd = {
  roomCommand: (c: string, edge?: "press" | "release") =>
    ({ command: "RoomCommand", params: edge ? [c, edge] : [c] }),
  setLevel: (itemId: string, value: string | number) =>
    ({ command: "SetLevel", params: [itemId, String(value)] }),
  listAction: (verb: string, itemId: string) =>
    ({ command: "ListAction", params: [verb, itemId] }),
};

/** Parse a gui_xml action string ("RoomCommand&1E;OFF") into command+params. */
export function parseGuiAction(action: string): { command: string; params: string[] } {
  const [command, ...params] = action.split(RS);
  return { command, params };
}
