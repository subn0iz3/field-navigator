// Render captured gui.xml + guidata.xml to a standalone HTML file.
//
//   npx tsx src/cli/snapshot.ts [--screen 0] [--all]
//
// Offline: reads capture/, writes capture/snapshot.html. Useful as a visual
// check on the renderer and as a way to inspect a captured system with no
// controller present.

import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { parseGui, parseGuiData } from "../gui/guiModel";
import { renderScreen, PANEL_CSS } from "../gui/renderHtml";

const argv = process.argv.slice(2);
const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const CAPTURE = fileURLToPath(new URL("../../capture/", import.meta.url));

if (!existsSync(CAPTURE + "gui.xml")) {
  console.error("No capture/gui.xml — run `npx tsx src/cli/bringup.ts` (and setup.ts) first.");
  process.exit(1);
}

const gui = parseGui(readFileSync(CAPTURE + "gui.xml", "utf8"));
const data = existsSync(CAPTURE + "guidata.xml")
  ? parseGuiData(readFileSync(CAPTURE + "guidata.xml", "utf8"))
  : { values: {} as Record<string, string>, pushActions: [], version: undefined };

const wanted = argv.includes("--all") || !flag("screen")
  ? gui.screens
  : gui.screens.filter((s) => s.id === flag("screen"));

const panels = wanted.map((s) => `
  <figure>
    <figcaption>${s.id}</figcaption>
    <div class="panel">${renderScreen(s, data.values, { fontStyles: gui.fontStyles })}</div>
  </figure>`).join("");

const html = `<!doctype html><html><head><meta charset="utf-8">
<title>Field Navigator snapshot</title><style>
body{background:#0d0d0f;color:#e8e8ea;font-family:system-ui,sans-serif;margin:0;padding:24px}
h1{font-size:16px;margin:0 0 4px} p{color:#9b9ba3;font-size:12px;margin:0 0 20px}
.grid{display:flex;flex-wrap:wrap;gap:20px}
figure{margin:0} figcaption{font-size:11px;color:#8b8b93;margin-bottom:6px;
  font-family:ui-monospace,monospace}
${PANEL_CSS}
.panel{border:1px solid #2a2a30;border-radius:10px}
</style></head><body>
<h1>Field Navigator — GUI snapshot</h1>
<p>${gui.screens.length} screens · ${Object.keys(data.values).length} live values${
  data.version ? ` · cerebellum ${data.version}` : ""}</p>
<div class="grid">${panels}</div>
</body></html>`;

const out = CAPTURE + "snapshot.html";
writeFileSync(out, html);
console.log(`rendered ${wanted.length} screen(s), ${Object.keys(data.values).length} live values -> ${out}`);
