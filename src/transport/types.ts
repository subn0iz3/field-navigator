// Transport interfaces: the seams each platform plugs into under the pure
// protocol core (src/protocol/).
//
//   HTTP  Node fetch (nodeHttp)  | Android native bridge (nativeHttp)
//   UDP   Node dgram (nodeUdp)   | Android native bridge (nativeUdp)

export interface HttpRequest {
  method: string;
  /** Path + query as the server sees it, e.g. "/tr2/<id>/gui_xml". */
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  /** Raw bytes — pairing returns 32 raw binary bytes, not text. */
  body: Uint8Array;
  /** UTF-8 decode of `body`, for the XML/JSON routes. */
  text(): string;
}

export interface HttpTransport {
  request(req: HttpRequest): Promise<HttpResponse>;
}

export interface UdpTransport {
  /** Fire-and-forget datagram; cerebellum never replies on this socket. */
  send(datagram: string): Promise<void>;
  close(): Promise<void>;
}
