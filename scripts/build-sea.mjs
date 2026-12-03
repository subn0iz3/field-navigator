// Build a single-file executable (Node SEA) for the platform you are on.
//   node scripts/build-sea.mjs [--release]
//
// SEA cannot cross-compile: the blob is injected into a copy of the running
// node binary, so run this once per target platform.
// SEA needs a CommonJS entry, so esbuild bundles the server to one .cjs; web/
// is prebuilt and embedded as SEA assets (see pageAsset in bridge.ts).

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, copyFileSync, rmSync, existsSync, statSync, chmodSync, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "build");
const platform = process.platform;
const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

// Release names carry version, platform and arch so builds never collide.
const release = process.argv.includes("--release");
const suffix = `-v${version}-${platform}-${process.arch}`;
const exeName = (release ? `field-navigator${suffix}` : "field-navigator")
  + (platform === "win32" ? ".exe" : "");
const exePath = join(OUT, exeName);

/**
 * The LICENSE of the Node.js runtime being embedded. Official Node downloads
 * ship it beside the binary; distro packages often do not, so fall back to the
 * Node.js repository at this exact version tag.
 */
async function nodeLicense() {
  const bin = dirname(process.execPath);
  for (const p of [join(bin, "LICENSE"), join(bin, "..", "LICENSE")]) {
    if (existsSync(p)) return readFileSync(p, "utf8");
  }
  const url = `https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`no Node.js LICENSE beside ${process.execPath}, and ${url} answered ${res.status}`);
  return res.text();
}

const run = (cmd, args) =>
  execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });

// Clear outputs one by one: Windows locks a running executable (EBUSY). A
// locked leftover is skipped; only a locked target is an error.
mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) {
  try { rmSync(join(OUT, f), { recursive: true, force: true }); }
  catch (e) {
    if (e?.code !== "EBUSY" && e?.code !== "EPERM") throw e;
    if (f === exeName) {
      throw new Error(
        `cannot replace ${f}: it is still running. Close it and build again.`,
      );
    }
    // Anything else locked is a leftover we can write over.
  }
}

// 1. the browser bundle
await build({
  entryPoints: [join(ROOT, "web/app.ts")],
  outfile: join(OUT, "app.js"),
  bundle: true, format: "esm", target: "es2020", logLevel: "silent",
});
copyFileSync(join(ROOT, "web/index.html"), join(OUT, "index.html"));

// 2. the server, as CommonJS. esbuild stays external: the packaged bridge
//    serves the prebuilt app.js and never reaches it.
await build({
  entryPoints: [join(ROOT, "src/server/bridge.ts")],
  outfile: join(OUT, "bridge.cjs"),
  bundle: true, format: "cjs", platform: "node", target: "node20",
  external: ["esbuild"], logLevel: "silent",
  define: { __APP_VERSION__: JSON.stringify(version) },
});

// 3. the SEA blob
writeFileSync(join(OUT, "sea-config.json"), JSON.stringify({
  main: join(OUT, "bridge.cjs"),
  output: join(OUT, "sea-prep.blob"),
  disableExperimentalSEAWarning: true,
  assets: { "index.html": join(OUT, "index.html"), "app.js": join(OUT, "app.js") },
}, null, 2));
run(process.execPath, ["--experimental-sea-config", join(OUT, "sea-config.json")]);

// 4. inject it into a copy of this node binary
copyFileSync(process.execPath, exePath);
chmodSync(exePath, 0o755);

// macOS will not run a binary whose signature no longer matches: strip it
// before injection, ad-hoc sign after. Mach-O also needs a named segment.
if (platform === "darwin") {
  try { run("codesign", ["--remove-signature", exePath]); }
  catch { console.warn("  codesign --remove-signature failed (continuing)"); }
}

// Run postject's CLI through node, not npx: Node 20.12+ will not spawn a .cmd
// without shell:true, so `npx.cmd` fails with EINVAL on Windows.
const postjectCli = createRequire(import.meta.url).resolve("postject/dist/cli.js");
const postjectArgs = [
  postjectCli, exePath, "NODE_SEA_BLOB", join(OUT, "sea-prep.blob"),
  "--sentinel-fuse", "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
];
if (platform === "darwin") postjectArgs.push("--macho-segment-name", "NODE_SEA");
run(process.execPath, postjectArgs);

if (platform === "darwin") {
  // Ad-hoc only: other Macs need a Developer ID and notarisation.
  try { run("codesign", ["--sign", "-", exePath]); }
  catch { console.warn("  codesign --sign failed; the binary may not run on this Mac"); }
}

if (!existsSync(exePath)) throw new Error("no executable produced");

// Catches a missing __APP_VERSION__ define.
const reported = run(exePath, ["--version"]).trim();
if (!reported.includes(version)) {
  throw new Error(`binary reports "${reported}", expected version ${version}`);
}

const mb = (p) => (statSync(p).size / 1024 / 1024).toFixed(0);
console.log(`${exeName}  ${mb(exePath)} MB  (${platform}-${process.arch})`);
console.log(`  ${reported}`);

if (release) {
  const sum = createHash("sha256").update(readFileSync(exePath)).digest("hex");
  writeFileSync(`${exePath}.sha256`, `${sum}  ${exeName}\n`);

  // Licenses ship with the binary: ours, the bundled libraries' (MIT requires
  // the notice in every copy), and Node's, since the executable is a copy of it.
  const notices = ["LICENSE", "THIRD_PARTY_NOTICES.md", "NODE_LICENSE"];
  copyFileSync(join(ROOT, "LICENSE"), join(OUT, "LICENSE"));
  copyFileSync(join(ROOT, "THIRD_PARTY_NOTICES.md"), join(OUT, "THIRD_PARTY_NOTICES.md"));
  writeFileSync(join(OUT, "NODE_LICENSE"), await nodeLicense());

  let archive;
  if (platform === "win32") {
    archive = `${exePath}.zip`;
    const paths = [exeName, ...notices].map((f) => `'${join(OUT, f)}'`).join(",");
    run("powershell", ["-NoProfile", "-Command",
      `Compress-Archive -Path ${paths} -DestinationPath '${archive}' -Force`]);
  } else {
    archive = `${exePath}.tar.gz`;
    run("tar", ["-czf", archive, "-C", OUT, exeName, ...notices]);
  }
  console.log(`  sha256    ${sum.slice(0, 16)}…`);
  console.log(`  archive   ${archive.split(/[\\/]/).pop()}  ${mb(archive)} MB`);
}
