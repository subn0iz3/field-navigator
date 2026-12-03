// What the UI needs from a controller, independent of who provides it: the
// Node bridge over HTTP (BridgeBackend) or an in-process client on Android
// (DirectBackend). Speaks XML strings and plain records, as the renderer does.

import type { GlyphTables } from "../src/gui/fontDecode";

export interface StatusInfo {
  connected: boolean;
  host: string;
  ip: string;
  version: string;
  paired: boolean;
  remoteId?: string;
  /** Set when another remote holds our address, so push updates are off. */
  note?: string;
}

export interface FoundController {
  host: string;
  name?: string;
}

export interface BrowseQuery {
  browseUri: string;
  offset: number;
  limit: number;
  /** `reload` re-reads the current level instead of navigating. */
  mode?: string;
}

/** Push updates (udp/5002 on the device running the client). */
export interface PushHandlers {
  /** A guidata fragment: values, screenContent, pushActions, list rows. */
  guidata(xml: string): void;
  /** The layout itself changed; the old one must not be patched. */
  reload(): void;
  /**
   * Whether the channel is up, and why not, reported by whoever bound the
   * socket. Without pushes, changes only arrive with the 10s poll.
   */
  status?(up: boolean, detail?: string): void;
}

/** A failed request, carrying the HTTP status the UI reacts to (401/409/500). */
export class BackendError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
    this.name = "BackendError";
  }
}

export interface Backend {
  status(): Promise<StatusInfo>;
  /** Controllers answering on the network. Never rejects; empty on failure. */
  discover(): Promise<FoundController[]>;
  connect(host: string): Promise<void>;
  /** Forget the pairing and go back to first-run. */
  reset(): Promise<void>;

  gui(): Promise<string>;
  guidata(): Promise<string>;
  glyphs(): Promise<GlyphTables>;

  browse(query: BrowseQuery, signal?: AbortSignal): Promise<string>;
  listback(): Promise<string>;
  setupRoom(roomId: string): Promise<void>;
  command(command: string, params: string[]): Promise<void>;

  /** Subscribe to pushes. Returns an unsubscribe. */
  subscribePush(handlers: PushHandlers): () => void;

  /** Where an `<image contentId>` should point (see RenderOptions.mediaUrl). */
  mediaUrl(contentId: string): string;
}

/** Talks to the Node bridge over its HTTP API. The desktop path. */
export class BridgeBackend implements Backend {
  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(path, init);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}) as { error?: string });
      throw new BackendError(body.error ?? `HTTP ${res.status}`, res.status);
    }
    return res.json() as Promise<T>;
  }

  private async text(path: string, init?: RequestInit): Promise<string> {
    const res = await fetch(path, init);
    if (!res.ok) throw new BackendError(`HTTP ${res.status}`, res.status);
    return res.text();
  }

  status() { return this.json<StatusInfo>("/api/status"); }

  async discover() {
    try { return await this.json<FoundController[]>("/api/discover"); }
    catch { return []; }
  }

  async connect(host: string) {
    await this.json(`/api/connect?host=${encodeURIComponent(host)}`, { method: "POST" });
  }

  async reset() {
    // A failure means the bridge already has no controller: same outcome.
    try { await fetch("/api/reset", { method: "POST" }); } catch { /* ignore */ }
  }

  gui() { return this.text("/api/gui"); }
  guidata() { return this.text("/api/guidata"); }
  glyphs() { return this.json<GlyphTables>("/api/glyphs"); }

  browse(q: BrowseQuery, signal?: AbortSignal) {
    const params = new URLSearchParams({
      browseUri: q.browseUri, offset: String(q.offset), limit: String(q.limit),
    });
    if (q.mode) params.set("mode", q.mode);
    return this.text(`/api/browse?${params}`, { signal });
  }

  listback() { return this.text("/api/listback"); }

  async setupRoom(roomId: string) {
    await this.json(`/api/setup?room=${encodeURIComponent(roomId)}`, { method: "POST" });
  }

  async command(command: string, params: string[]) {
    await this.json("/api/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command, params }),
    });
  }

  subscribePush(handlers: PushHandlers) {
    const es = new EventSource("/api/events");
    es.addEventListener("guidata", (e) => handlers.guidata((e as MessageEvent).data as string));
    es.addEventListener("reload", () => handlers.reload());
    es.onopen = () => handlers.status?.(true);
    es.onerror = () => handlers.status?.(false, "reconnecting");
    return () => es.close();
  }

  mediaUrl(contentId: string) {
    return `/media?contentId=${encodeURIComponent(contentId)}`;
  }
}
