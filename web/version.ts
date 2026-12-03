/**
 * This build's version, baked in by esbuild `define` from package.json. Not the
 * controller's version, which the status line shows. Its own module so the UI
 * and the backend can share it.
 */
declare const __APP_VERSION__: string | undefined;

export const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
