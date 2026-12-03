// UDP commands over the Android native bridge. Send-only: cerebellum never
// answers on the command socket; effects arrive on the push channel.

import { nativeUdpSend } from "./nativeBridge";
import type { UdpTransport } from "./types";
import { CEREBELLUM_UDP_PORT } from "../protocol/constants";

export interface NativeUdpOptions {
  host: string;
  port?: number;
}

export function nativeUdpTransport(opts: NativeUdpOptions): UdpTransport {
  const port = opts.port ?? CEREBELLUM_UDP_PORT;
  return {
    async send(datagram: string) {
      // latin1: the frame is bytes with an RS separator, not Unicode text.
      const bytes = new Uint8Array(datagram.length);
      for (let i = 0; i < datagram.length; i++) bytes[i] = datagram.charCodeAt(i) & 0xff;
      await nativeUdpSend(opts.host, port, bytes);
    },
    async close() { /* a send-only socket is opened and closed per datagram */ },
  };
}
