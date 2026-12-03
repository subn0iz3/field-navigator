// The socket half of controller discovery (Node). Parsing lives in
// src/protocol/discovery.ts.

import dgram from "node:dgram";
import { networkInterfaces } from "node:os";
import {
  searchRequest, parseAnnouncement, mergeController,
  SDDP_ADDRESS, SDDP_PORT, type Controller,
} from "../protocol/discovery";

export interface DiscoverOptions {
  /** How long to listen. The hardware asks responders to wait up to MX=5s. */
  timeoutMs?: number;
  /** Called as each controller appears, so a UI can fill in progressively. */
  onFound?: (c: Controller) => void;
}

/** Every non-internal IPv4 address on this machine. */
function localAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((a) => a ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal)
    .map((a) => a.address);
}

/**
 * Ask the network which controllers are out there.
 *
 * Binds an EPHEMERAL port, not 1900: controllers answer a search unicast to
 * its source port, and on Windows the SSDP service owns 1900 (the bind
 * succeeds under reuseAddr, then nothing arrives). Unsolicited `ssdp:alive`
 * notices are therefore not heard; they are not needed.
 */
export function discoverControllers(opts: DiscoverOptions = {}): Promise<Controller[]> {
  const timeoutMs = opts.timeoutMs ?? 6000;

  return new Promise((resolve) => {
    let found: Controller[] = [];
    const sockets: dgram.Socket[] = [];
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      for (const s of sockets) { try { s.close(); } catch { /* already closing */ } }
      resolve(found);
    };

    // One socket per interface: a single socket multicasts out whichever
    // interface the OS picks, often a dead NIC, VPN or virtual adapter.
    const addresses = localAddresses();
    const bindTo: (string | undefined)[] = addresses.length ? addresses : [undefined];

    for (const address of bindTo) {
      const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
      sockets.push(socket);

      socket.on("message", (msg, rinfo) => {
        const c = parseAnnouncement(msg.toString("latin1"), rinfo.address);
        if (!c) return;
        const before = found.length;
        found = mergeController(found, c);
        if (found.length !== before) opts.onFound?.(c);
      });

      // One interface failing is normal (a down adapter, no multicast route);
      // the others still answer, so this must not reject the whole search.
      socket.on("error", () => { try { socket.close(); } catch { /* gone */ } });

      socket.bind(0, address, () => {
        try { socket.setBroadcast(true); } catch { /* not fatal */ }
        try { if (address) socket.setMulticastInterface(address); } catch { /* not fatal */ }
        // Ask twice, a beat apart, in case one datagram is lost.
        const ask = () => {
          try { socket.send(searchRequest(), SDDP_PORT, SDDP_ADDRESS); } catch { /* listen anyway */ }
        };
        ask();
        setTimeout(() => { if (!done) ask(); }, 900);
      });
    }

    setTimeout(finish, timeoutMs);
  });
}
