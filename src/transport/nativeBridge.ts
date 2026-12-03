// The JS half of the Android native bridge.
//
// Java exposes methods on `window.FieldNavNative` and calls back into
// `window.__fieldnav`. A @JavascriptInterface method cannot block, so I/O takes
// a request id and settles later; this turns that into promises and events.
// In an ordinary browser `isNative` is false and none of this is used.

export interface NativeHttpResult {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}

export interface NativeDatagram {
  from: string;
  data: Uint8Array;
}

interface NativeApi {
  load(key: string): string | null;
  save(key: string, value: string): void;
  remove(key: string): void;
  localIp(): string;
  http(id: string, method: string, url: string, headersJson: string, bodyBase64: string): void;
  udpSend(id: string, host: string, port: number, dataBase64: string): void;
  udpListen(id: string, port: number): void;
  udpStopListening(): void;
  takeBody(id: string): string;
  discover(id: string, requestBase64: string, group: string, port: number, timeoutMs: number): void;
}

/** Looked up per call rather than captured at import, to avoid injection races. */
const getApi = () => (globalThis as { FieldNavNative?: NativeApi }).FieldNavNative;

/** Is this bundle running inside the Android shell? */
export const isNative = () => !!getApi();

/** The native API, or a throw. Call sites are already behind `isNative`. */
function need(): NativeApi {
  const api = getApi();
  if (!api) throw new Error("native bridge unavailable");
  return api;
}

// ---- promise plumbing -----------------------------------------------------

type Pending = { resolve(value: unknown): void; reject(err: Error): void };
const pending = new Map<string, Pending>();
let sequence = 0;

type Listener = (value: Record<string, unknown>) => void;
const listeners = new Map<string, Set<Listener>>();

// Installed unconditionally; in a browser nothing calls it.
{
  (globalThis as Record<string, unknown>).__fieldnav = {
    settle(json: string) {
      const msg = JSON.parse(json) as { id: string; value?: unknown; error?: string };
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error !== undefined) p.reject(new Error(msg.error));
      else p.resolve(msg.value);
    },
    emit(json: string) {
      const msg = JSON.parse(json) as { event: string; value: Record<string, unknown> };
      for (const l of listeners.get(msg.event) ?? []) l(msg.value);
    },
  };
}

/** Every native call is bounded, so a settle that never arrives becomes an error. */
const CALL_TIMEOUT_MS = 20_000;

function call<T>(start: (id: string) => void, label = "native call"): Promise<T> {
  const id = `r${++sequence}`;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${label} did not answer within ${CALL_TIMEOUT_MS / 1000}s`));
    }, CALL_TIMEOUT_MS);
    const done = (fn: (v: never) => void) => (v: never) => { clearTimeout(timer); fn(v); };
    pending.set(id, {
      resolve: done(resolve as (v: never) => void),
      reject: done(reject as (v: never) => void),
    });
    try { start(id); } catch (e) { clearTimeout(timer); pending.delete(id); reject(e as Error); }
  });
}

function on(event: string, listener: Listener): () => void {
  let set = listeners.get(event);
  if (!set) listeners.set(event, (set = new Set()));
  set.add(listener);
  return () => set!.delete(listener);
}

// ---- base64, because the bridge carries bytes as strings ------------------

const toBase64 = (bytes: Uint8Array) => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

const fromBase64 = (b64: string) => {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

// ---- the capabilities themselves ------------------------------------------

export function nativeHttp(
  method: string, url: string, headers: Record<string, string>, body?: Uint8Array,
): Promise<NativeHttpResult> {
  // The body stays on the Java side and is collected by id afterwards: a
  // layout is too large to push through evaluateJavascript.
  let requestId = "";
  return call<{ status: number; headers: Record<string, string> }>((id) => {
    requestId = id;
    need().http(id, method, url, JSON.stringify(headers), body ? toBase64(body) : "");
  }, `${method} ${url}`).then((r) => ({
    status: r.status,
    headers: r.headers,
    body: fromBase64(need().takeBody(requestId)),
  }));
}

export function nativeUdpSend(host: string, port: number, data: Uint8Array): Promise<void> {
  return call<void>((id) => need().udpSend(id, host, port, toBase64(data))).then(() => undefined);
}

/** Start listening for pushes. Resolves once the socket is bound. */
export async function nativeUdpListen(
  port: number, onFrame: (frame: NativeDatagram) => void,
): Promise<() => void> {
  const off = on("push", (v) => onFrame({ from: String(v.from), data: fromBase64(String(v.data)) }));
  try {
    await call<void>((id) => need().udpListen(id, port), "udp listen");
  } catch (e) {
    off();
    throw e;
  }
  return () => { off(); need().udpStopListening(); };
}

/**
 * Send a search and collect the replies. Request and parsing live in
 * src/protocol/discovery.ts; Java only sends on each interface and listens.
 */
export function nativeDiscover(
  request: Uint8Array, group: string, port: number, timeoutMs: number,
): Promise<NativeDatagram[]> {
  return call<{ replies: { from: string; data: string }[] }>((id) =>
    need().discover(id, toBase64(request), group, port, timeoutMs), "discovery",
  ).then((r) => r.replies.map((x) => ({ from: x.from, data: fromBase64(x.data) })));
}

/** Where the controller should send pushes: this device on the local network. */
export const nativeLocalIp = () => getApi()?.localIp() ?? "";

/**
 * Persistent storage in SharedPreferences: a file:// page has an opaque origin
 * whose localStorage is not reliably kept.
 */
export const nativeStore = {
  get: (key: string) => getApi()?.load(key) ?? null,
  set: (key: string, value: string) => getApi()?.save(key, value),
  remove: (key: string) => getApi()?.remove(key),
};
