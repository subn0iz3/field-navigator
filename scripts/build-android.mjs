// Bundle the web UI into the Android app's assets, then build the APK.
//   node scripts/build-android.mjs [--release]
// The UI is the same code the desktop bridge serves; the web app picks its
// Backend at runtime by whether FieldNavNative is present.
// Needs an Android SDK (ANDROID_HOME, else ~/Android/Sdk) and Gradle (GRADLE, else `gradle` on PATH).
import { build } from "esbuild";
import { copyFileSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WWW = resolve(ROOT, "android/app/src/main/assets/www");
const release = process.argv.includes("--release");

// Without signing config Gradle quietly emits an unsigned APK; refuse up front.
if (release && !existsSync(resolve(ROOT, "android/keystore.properties"))) {
  console.error("  --release needs android/keystore.properties (storeFile, storePassword, keyAlias, keyPassword)");
  process.exit(1);
}

// package.json is the single source of the version (manifest, UI, filename).
const { version } = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"));
// Android wants a monotonic integer, and semver is not one. 1.2.3 -> 10203.
const [major, minor, patch] = version.split(".").map((n) => parseInt(n, 10) || 0);
const versionCode = major * 10000 + minor * 100 + patch;

mkdirSync(WWW, { recursive: true });

const out = await build({
  entryPoints: [resolve(ROOT, "web/app.ts")],
  bundle: true, format: "iife", target: "es2020",
  minify: release, write: false, logLevel: "silent",
  define: { __APP_VERSION__: JSON.stringify(version) },
});
writeFileSync(resolve(WWW, "app.js"), out.outputFiles[0].text);
writeFileSync(resolve(WWW, "index.html"), readFileSync(resolve(ROOT, "web/index.html"), "utf8"));
// Licenses ship inside the APK (MIT requires its notice in every copy).
copyFileSync(resolve(ROOT, "LICENSE"), resolve(WWW, "LICENSE.txt"));
copyFileSync(resolve(ROOT, "THIRD_PARTY_NOTICES.md"), resolve(WWW, "THIRD_PARTY_NOTICES.md"));
console.log(`  web assets -> ${(out.outputFiles[0].text.length / 1024).toFixed(0)} KB`);

const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
  ?? resolve(process.env.HOME ?? "", "Android/Sdk");   // Android Studio's default
if (!existsSync(sdk)) {
  console.error(`  no Android SDK at ${sdk} -- set ANDROID_HOME`);
  process.exit(1);
}
writeFileSync(resolve(ROOT, "android/local.properties"), `sdk.dir=${sdk}\n`);

const gradle = process.env.GRADLE ?? "gradle";   // else whatever is on PATH
const task = release ? "assembleRelease" : "assembleDebug";
const r = spawnSync(gradle, [
  task, "--console=plain", "-q",
  `-PversionName=${version}`, `-PversionCode=${versionCode}`,
], {
  cwd: resolve(ROOT, "android"), stdio: "inherit", env: { ...process.env, ANDROID_HOME: sdk },
});
if (r.error) {
  console.error(`  could not run Gradle (${gradle}): ${r.error.message} -- set GRADLE`);
  process.exit(1);
}
if (r.status !== 0) process.exit(r.status ?? 1);

// Copy to android/build/ (gitignored) under a versioned name. Not build/:
// scripts/build-sea.mjs empties that on every run.
const kind = release ? "release" : "debug";
const built = resolve(ROOT, `android/app/build/outputs/apk/${kind}/app-${kind}.apk`);
const outDir = resolve(ROOT, "android/build");
mkdirSync(outDir, { recursive: true });
const named = resolve(outDir, `field-navigator-${version}-${kind}.apk`);
copyFileSync(built, named);
console.log(`  ${named.replace(ROOT + "/", "")}  (versionName ${version}, versionCode ${versionCode})`);
