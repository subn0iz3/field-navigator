// Wire constants for the TR2/NEEO remote protocol served by a Control4
// controller's `cerebellum` service.
//
//   HTTP :3001   pairing, layout (gui_xml), live values (guidata_xml), browse
//   UDP  :3201   button and room commands
//   UDP  :5002   push updates, sent by the controller to the remote

/** cerebellum's HTTP API. */
export const CEREBELLUM_HTTP_PORT = 3001;

/** cerebellum's UDP command port. */
export const CEREBELLUM_UDP_PORT = 3201;

/**
 * Port on the REMOTE where cerebellum sends push updates. It sends to the ip
 * registered at pairing, so an unroutable registered ip receives nothing.
 */
export const CEREBELLUM_PUSH_PORT = 5002;

/** Directory page size; matches the hardware remote's request pattern. */
export const LIST_PAGE_SIZE = 64;

/** Record Separator (0x1E): delimits UDP command fields and GUI action args. */
export const RS = "\x1e";

/**
 * The controller accepts a nonce of "0" on the builds tested. Re-check on a
 * new controller version (`npm run pair` reports it).
 */
export const DEFAULT_NONCE = "0";

/** Path template for the pairing endpoint. */
export const pairingPath = (remoteId: string) => `/tr2/${remoteId}/key`;
export const guiXmlPath = (remoteId: string) => `/tr2/${remoteId}/gui_xml`;
export const guiDataXmlPath = (remoteId: string) => `/tr2/${remoteId}/guidata_xml`;
export const directoryBrowsePath = (remoteId: string) => `/tr2/${remoteId}/directory/browse`;
export const directoryListbackPath = (remoteId: string) => `/tr2/${remoteId}/directory/listback`;

/** cerebellum requires the remote id to match /^[a-f0-9]+$/i. */
export const REMOTE_ID_RE = /^[a-f0-9]+$/i;
