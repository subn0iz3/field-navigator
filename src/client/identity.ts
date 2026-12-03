// Which remote id to pair as, and which ip to register. Shared by the laptop
// bridge and the Android app; pure, so test/identity.test.ts covers it.
//
// cerebellum resolves a UDP command to the FIRST remote registered at the
// frame's ip, for as long as it runs. A later identity at the same ip never
// wins: HTTP works, the screens load, and every button press fails its
// signature check with nothing to say so (UDP gets no reply).
//
// Pairing as an id re-keys it, so an id is only taken over when this install
// has paired as it before (knownIds). The id at our address may instead belong
// to someone else -- a hardware remote that held this DHCP lease earlier, or a
// pairing from another install on this machine -- and re-keying that would cut
// it off until it re-pairs. Then we keep our own id and register a per-remote,
// non-routable frame ip (uniqueFrameIp): commands resolve and the other device
// is untouched. The cost is push updates, which are sent to the registered ip,
// so the UI polls until the controller restarts or the other remote moves.

import { uniqueFrameIp } from "../protocol/pairing";
import type { StoredPairing } from "./cerebellumClient";

/** GET /tr2/registeredRemotes: id -> registration, in lookup order. */
export type RegisteredRemotes = Record<string, { ip?: string }>;

export const REGISTERED_REMOTES_PATH = "/tr2/registeredRemotes";

/** Parse the table, or undefined if it is not the shape we expect. */
export function parseRegisteredRemotes(text: string): RegisteredRemotes | undefined {
  try {
    const t: unknown = JSON.parse(text);
    return t && typeof t === "object" && !Array.isArray(t) ? (t as RegisteredRemotes) : undefined;
  } catch {
    return undefined;
  }
}

/** The id the controller resolves frames carrying `ip` to: the first registered there. */
export function winnerAt(table: RegisteredRemotes, ip: string): string | undefined {
  return Object.keys(table).find((id) => table[id]?.ip === ip);
}

export interface IdentityInput {
  /** The registration table, or undefined if it could not be read. */
  table?: RegisteredRemotes;
  /** The address we would register so push updates can reach us. */
  lanIp?: string;
  /** Our current remote id, if we have one. */
  mine?: string;
  /** Every id this install has paired as. Only these are ever taken over. */
  knownIds: string[];
}

export interface IdentityChoice {
  /** Pair as this id; undefined means generate a new one. */
  remoteId?: string;
  /**
   * Register this ip; undefined means the client derives uniqueFrameIp() from
   * whatever id it ends up with.
   */
  ip?: string;
  /** Set when a remote that is not ours holds `lanIp`: its id. Push is off. */
  addressHeldBy?: string;
}

export function chooseIdentity({ table, lanIp, mine, knownIds }: IdentityInput): IdentityChoice {
  // No table (an older controller, a network error) or no address to compare:
  // behave as before, at the LAN address.
  const winner = table && lanIp ? winnerAt(table, lanIp) : undefined;
  if (!winner || winner === mine) return { remoteId: mine, ip: lanIp };
  if (knownIds.includes(winner)) return { remoteId: winner, ip: lanIp };
  return { remoteId: mine, ip: mine ? uniqueFrameIp(mine) : undefined, addressHeldBy: winner };
}

/** One line for the log and the UI when push is off because of addressHeldBy. */
export function addressHeldNote(choice: IdentityChoice, lanIp: string | undefined, frameIp: string): string | undefined {
  if (!choice.addressHeldBy) return undefined;
  return `another remote (${choice.addressHeldBy}) is registered at ${lanIp}: commands use frame ip ${frameIp}, `
    + "and push updates are off until the controller restarts, so the screen refreshes by polling";
}

/** The ids a stored record says this install has used, including its current one. */
export function knownIdsOf(stored: { remoteId?: string; remoteIds?: unknown } | undefined): string[] {
  const ids = new Set<string>();
  if (Array.isArray(stored?.remoteIds)) {
    for (const id of stored.remoteIds) if (typeof id === "string") ids.add(id);
  }
  if (stored?.remoteId) ids.add(stored.remoteId);
  return [...ids];
}

/** What the bridge writes to pairing.json: the pairing, its controller, and every id used. */
export interface PairingRecord extends StoredPairing {
  host: string;
  remoteIds: string[];
}

export function pairingRecord(exported: StoredPairing, host: string, knownIds: string[]): PairingRecord {
  return { ...exported, host, remoteIds: [...new Set([...knownIds, exported.remoteId])] };
}
