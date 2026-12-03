# Contributing

```bash
npm install
npm test        # offline suite, no controller needed
npx tsc --noEmit
```

## Command-line tools

```bash
npm run pair -- --host <ip>            # pair, check the protocol, save captures
npm run rooms -- --host <ip>           # list rooms
npm run bind -- --host <ip> --room 18  # bind to a room (CHANGES THE PROJECT)
npm run verify:udp -- --host <ip>      # prove commands are accepted (sends one CANCEL press)
npm run verify:list -- --host <ip>     # prove directory browse and paging (read-only)
npm run snapshot                       # offline: render capture/ to capture/snapshot.html
```

`FIELDNAV_HOST` works in place of `--host`. No tool defaults to a real
controller.

`verify:udp` sends one deliberately bad frame and one good one and reads the
controller's `SIGNATURE_MISMATCH` counter: it must rise for the first and not
the second. Use it when buttons seem to do nothing.

## Single-file executable

```bash
npm run build:sea   # -> build/field-navigator
npm run release     # -> build/field-navigator-v<version>-<platform>-<arch> (+ .sha256, archive)
```

Node cannot cross-compile these, so build on each platform;
`.github/workflows/release.yml` does it for Linux, Windows and macOS on a `v*`
tag. The macOS build is ad-hoc signed only.

A packaged binary keeps its state in a per-user data directory
(`%LOCALAPPDATA%\field-navigator`, `~/Library/Application Support/field-navigator`
or `~/.local/share/field-navigator`); a checkout uses `capture/`.

## How it works

```
src/protocol/   wire protocol: pairing, signing, UDP framing, push updates
src/transport/  HTTP / UDP / discovery for Node and the Android bridge
src/client/     CerebellumClient, and which identity to pair as (identity.ts)
src/gui/        layout parsing and HTML rendering, shared by Node and the browser
src/server/     the laptop bridge: serves web/, signs requests, owns the sockets
src/cli/        the tools above
web/            the UI, used by the bridge and the Android app
android/        the Android shell
```

Things that are easy to trip over:

- **The frame ip must be unique per remote.** The controller maps a command to
  the *first* remote registered at the ip inside the frame. A later remote at
  the same ip gets `SIGNATURE_MISMATCH` on every correctly signed command while
  HTTP keeps working. `src/client/identity.ts` handles this; registrations live
  in memory until the controller restarts.
- **Push updates go to the registered ip**, so a non-routable one
  (`--ip unique`, `198.18/15`) means no pushes and the UI polls.
- **Some images are built into the hardware remote** and served by nobody;
  `src/gui/builtinAssets.ts` draws stand-ins.

## Keeping real site details out of commits

`capture/` is gitignored: it holds the pairing secret and project details.
Never commit it, and never build a test fixture by trimming a capture. Use
these placeholders in docs and tests:

| Kind | Placeholder |
|---|---|
| Any address | `192.0.2.10` (RFC 5737) |
| Frame ip | `198.18.x.x` (RFC 2544) |
| MAC / serial | `00:0F:FF:12:34:56` / `000FFF123456` |
| Remote id | `0123456789ab`, `0123456789cd`, `0123456789abcdef` |
