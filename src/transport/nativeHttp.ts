// HTTP over the Android native bridge. fetch cannot be used: the controller
// sends no CORS headers, so any cross-origin request to it is blocked.
//
// Bodies are bytes: `/key` answers with 32 raw bytes that UTF-8 would corrupt.

import { nativeHttp } from "./nativeBridge";
import type { HttpRequest, HttpResponse, HttpTransport } from "./types";

export interface NativeHttpOptions {
  host: string;
  port?: number;
}

export function nativeHttpTransport(opts: NativeHttpOptions): HttpTransport {
  const base = `http://${opts.host}:${opts.port ?? 3001}`;
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      const body = req.body === undefined ? undefined : new TextEncoder().encode(req.body);
      const res = await nativeHttp(req.method, base + req.path, req.headers ?? {}, body);
      return {
        status: res.status,
        headers: res.headers,
        body: res.body,
        text: () => new TextDecoder().decode(res.body),
      };
    },
  };
}
