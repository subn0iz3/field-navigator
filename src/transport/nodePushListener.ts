// Receive push updates (Node): zlib-deflated UDP datagrams on port 5002.
// Inflates and hands the text on; verification is in src/protocol/pushUpdate.ts.

import dgram from "node:dgram";
import { inflate } from "node:zlib";
import { CEREBELLUM_PUSH_PORT } from "../protocol/constants";

export interface PushListenerOptions {
  port?: number;
  /** Local address to bind; omit to listen on all interfaces. */
  bindAddress?: string;
  /** Inflated datagram text, ready for parsePushUpdate. */
  onMessage: (text: string, from: string) => void;
  /** Decompression failures and socket errors. */
  onError?: (err: Error) => void;
}

export interface PushListener {
  /** Resolves once the socket is bound and updates can arrive. */
  listening: Promise<void>;
  close(): Promise<void>;
}

export function nodePushListener(opts: PushListenerOptions): PushListener {
  const port = opts.port ?? CEREBELLUM_PUSH_PORT;
  const socket = dgram.createSocket("udp4");

  socket.on("error", (err) => opts.onError?.(err));

  socket.on("message", (buf, rinfo) => {
    inflate(buf, (err, out) => {
      if (err) {
        opts.onError?.(new Error(`failed to decompress push update (${buf.length} bytes): ${err.message}`));
        return;
      }
      opts.onMessage(out.toString("utf8"), rinfo.address);
    });
  });

  const listening = new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.bind({ address: opts.bindAddress, port }, () => resolve());
  });

  return {
    listening,
    close: () => new Promise<void>((resolve) => socket.close(() => resolve())),
  };
}
