// Controller discovery: an SSDP-style multicast search for `c4:director`,
// byte-for-byte the request the hardware remote sends:
//
//   M-SEARCH * HTTP/1.1
//   HOST: 239.255.255.250:1900
//   MAN: "ssdp:discover"
//   MX: 5
//   ST: c4:director
//   CACHE-CONTROL: max-age = 5000, no-cache="Ext"
//
// Unprompted NOTIFY / ssdp:alive announcements are accepted too.
//
// The USN name is derived from the controller's serial (`ca10-<serial>`):
// show it so the user can tell controllers apart, but never persist it.

export const SDDP_ADDRESS = "239.255.255.250";
export const SDDP_PORT = 1900;
export const SDDP_SEARCH_TARGET = "c4:director";

/** The search datagram. `mx` is the seconds a responder may wait before replying. */
export function searchRequest(mx = 5): string {
  return [
    "M-SEARCH * HTTP/1.1",
    `HOST: ${SDDP_ADDRESS}:${SDDP_PORT}`,
    'MAN: "ssdp:discover"',
    `MX: ${mx}`,
    `ST: ${SDDP_SEARCH_TARGET}`,
    'CACHE-CONTROL: max-age = 5000, no-cache="Ext"',
    "", "",
  ].join("\r\n");
}

export interface Controller {
  /** Address to talk to — the datagram's source, not anything it claimed. */
  host: string;
  /** From the USN, e.g. `ca10-000FFF123456`. Display only. */
  name?: string;
}

/**
 * Interpret one datagram, or null if it is not a controller.
 *
 * The host comes from the SOURCE ADDRESS rather than any header: a LOCATION or
 * USN is attacker-controlled text on a shared network, and we are about to send
 * it a pairing request.
 */
export function parseAnnouncement(text: string, fromAddress: string): Controller | null {
  const headers = text.split(/\r?\n/);

  // Our own search looped back: it carries the same ST as a real reply.
  if (/^M-SEARCH\b/i.test(headers[0] ?? "")) return null;
  const value = (name: string) => {
    const line = headers.find((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`));
    return line?.slice(line.indexOf(":") + 1).trim();
  };

  // A search reply carries ST; an unprompted announcement carries NT.
  const target = (value("ST") ?? value("NT") ?? "").toLowerCase();
  if (target !== SDDP_SEARCH_TARGET) return null;

  // ssdp:byebye means the controller is going away, not arriving.
  if ((value("NTS") ?? "").toLowerCase() === "ssdp:byebye") return null;

  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(fromAddress)) return null;

  const usn = value("USN") ?? "";
  const name = usn.startsWith(`${SDDP_SEARCH_TARGET}:`)
    ? usn.slice(SDDP_SEARCH_TARGET.length + 1).trim() || undefined
    : undefined;

  return name ? { host: fromAddress, name } : { host: fromAddress };
}

/** Merge a new sighting into a list, keyed by address, newest name winning. */
export function mergeController(list: Controller[], found: Controller): Controller[] {
  const i = list.findIndex((c) => c.host === found.host);
  if (i < 0) return [...list, found];
  const merged = { ...list[i], ...found };
  return list.map((c, n) => (n === i ? merged : c));
}
