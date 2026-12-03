# Field Navigator

A Control4 navigator for field troubleshooting, on a laptop or an Android
phone. It pairs with a controller the way a TR2 / NEEO hardware remote does,
then shows that remote's screens and sends its commands.

> **Not affiliated with or endorsed by Control4, ADI, Snap One or NEEO.** Their names
> are used only to describe what this works with. Field Navigator ships no
> Control4 software, artwork or fonts; icons and images come from the
> controller you connect to. Use it only with controllers you own or are
> authorised to manage.

## Run it

Download the executable for your platform from
[Releases](../../releases) and run it, or from a checkout (Node 20+):

```bash
npm install
npm start
```

Your browser opens on a list of controllers found on the network. Pick one and
it pairs; next time it goes straight there. `--host <ip>` skips the list,
`--no-open` leaves the browser alone (the UI is at <http://localhost:8880>).

The first time, it asks which room to use.

Good to know:

- **Pairing adds a remote to the project**, just like adding a hardware remote,
  and only a dealer can remove it. Field Navigator reuses its identity rather
  than pairing again.
- **The UI is only reachable from the same machine.** To use it from another
  device, use the Android app or an SSH tunnel.
- **If the log says push updates are off**, another remote is registered at
  your address. Buttons still work; the screen updates by polling until the
  controller restarts.

Tested against cerebellum 1.80.2. It warns if the controller runs something
else.

## Android

```bash
node scripts/build-android.mjs            # debug APK -> android/build/
node scripts/build-android.mjs --release  # needs android/keystore.properties
```

Needs an Android SDK (`ANDROID_HOME`) and Gradle (`GRADLE`). The app talks to
the controller directly, no laptop needed.

## Building and contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the command-line tools, the
single-file executable build, how the code is laid out, and how to keep real
site details out of commits.

## License

Copyright (C) 2026 subn0iz3. Free software under the
[GNU AGPL v3](LICENSE) or later, WITHOUT ANY WARRANTY.

In short: use it freely. If you distribute a modified version, or let others
use one over a network, you must share its source under the same license.
Third-party code and licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
