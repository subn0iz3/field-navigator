// Node HTTP transport (bridge, CLIs, tests), on global fetch.
//
// Not usable from a browser: the controller sends no CORS headers (see
// nativeHttp.ts). Bodies are read as bytes because `/key` answers with 32 raw
// bytes that a UTF-8 decode would corrupt.

import type { HttpRequest, HttpResponse, HttpTransport } from "./types";

export interface NodeHttpOptions {
  host: string;
  port?: number;
  /** Per-request timeout in ms. */
  timeoutMs?: number;
}

export function nodeHttpTransport(opts: NodeHttpOptions): HttpTransport {
  const port = opts.port ?? 3001;
  const base = `http://${opts.host}:${port}`;
  const timeoutMs = opts.timeoutMs ?? 10_000;

  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const res = await fetch(base + req.path, {
          method: req.method,
          headers: req.headers,
          body: req.body,
          signal: ac.signal,
        });
        const body = new Uint8Array(await res.arrayBuffer());
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
        return {
          status: res.status,
          headers,
          body,
          text: () => new TextDecoder().decode(body),
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
