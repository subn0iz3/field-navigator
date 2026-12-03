// Who may talk to the bridge. It drives a customer's controller with no login,
// so it listens on loopback only -- and a loopback port is still reachable by
// any web page open in the same browser. Three checks close that:
//
//   Host            must name loopback at our port. A page that re-points its
//                   own hostname at 127.0.0.1 (DNS rebinding) still sends its
//                   own name here.
//   Origin /        a browser attaches these to cross-site requests; ours come
//   Sec-Fetch-Site  from the page we served, so anything else is another site.
//   method          routes that change something are POST-only, so an <img> or
//                   a link cannot fire them.
//
// Pure, so test/guard.test.ts can cover it without a server.

/** Routes that change the pairing, the project or the controller's state. */
export const POST_ONLY = new Set(["/api/reset", "/api/connect", "/api/setup", "/api/command"]);

export interface GuardedRequest {
  method?: string;
  pathname: string;
  headers: Record<string, string | string[] | undefined>;
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Why a request is refused, or undefined to let it through. */
export function refusal(req: GuardedRequest, port: number): { status: number; error: string } | undefined {
  const hosts = [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`];
  // Port 80 is the one a browser leaves out of Host.
  if (port === 80) hosts.push("localhost", "127.0.0.1", "[::1]");

  const host = one(req.headers.host)?.toLowerCase();
  if (!host || !hosts.includes(host)) return { status: 403, error: "unexpected Host" };

  const origin = one(req.headers.origin);
  if (origin !== undefined && !hosts.some((h) => origin.toLowerCase() === `http://${h}`)) {
    return { status: 403, error: "cross-origin request refused" };
  }

  // "none" is a user-typed address or a bookmark.
  const site = one(req.headers["sec-fetch-site"]);
  if (site !== undefined && site !== "same-origin" && site !== "none") {
    return { status: 403, error: "cross-site request refused" };
  }

  if (POST_ONLY.has(req.pathname) && req.method !== "POST") {
    return { status: 405, error: "POST only" };
  }
  return undefined;
}
