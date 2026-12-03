// Node UDP command transport. Send-only: cerebellum never replies to a command
// (state changes arrive via nodePushListener.ts).
//
// The remote is identified by the ip FIELD in the frame, not the source
// address, so the socket may egress from any interface.

import dgram from "node:dgram";
import type { UdpTransport } from "./types";
import { CEREBELLUM_UDP_PORT } from "../protocol/constants";

export interface NodeUdpOptions {
  host: string;
  port?: number;
  /** Optional local address to pin the egress interface. */
  bindAddress?: string;
}

export function nodeUdpTransport(opts: NodeUdpOptions): UdpTransport {
  const port = opts.port ?? CEREBELLUM_UDP_PORT;
  const socket = dgram.createSocket("udp4");
  let bound: Promise<void> | undefined;

  const ensureBound = () => {
    if (!bound) {
      bound = new Promise<void>((resolve, reject) => {
        socket.once("error", reject);
        socket.bind({ address: opts.bindAddress, port: 0 }, () => resolve());
      });
    }
    return bound;
  };

  return {
    async send(datagram: string): Promise<void> {
      await ensureBound();
      // The frame is ASCII + RS(0x1E), so latin1 and utf8 encode it identically.
      const buf = Buffer.from(datagram, "utf8");
      await new Promise<void>((resolve, reject) => {
        socket.send(buf, port, opts.host, (err) => (err ? reject(err) : resolve()));
      });
    },
    async close(): Promise<void> {
      await new Promise<void>((resolve) => socket.close(() => resolve()));
    },
  };
}
