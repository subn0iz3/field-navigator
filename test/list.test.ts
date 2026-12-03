// Directory browse (<listContent>) parsing. Fixtures under test/fixtures/list/
// have the shape a controller returns for each kind of row.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

import { renderList } from "../src/gui/renderHtml.ts";
import { parseListContent, isListXml, type ListRow } from "../src/gui/listModel.ts";
import { emptyListState, mergeWindow, renderedRows, nextOffset, replaceRows } from "../src/gui/listPaging.ts";
import { actionToCommand } from "../src/gui/guiModel.ts";
import { RS } from "../src/protocol/constants.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/list/${name}.xml`, import.meta.url), "utf8");

const ALL_FIXTURES = [
  "element", "element-image", "info", "header",
  "slider", "spinner", "buttons", "button-row", "empty",
];

test("envelope: listLength and listOffset are numbers", () => {
  const page = parseListContent(
    `<listContent listLength="240" listOffset="50"></listContent>`,
  );
  assert.equal(page.listLength, 240);
  assert.equal(page.listOffset, 50);
  assert.deepEqual(page.rows, []);
});

test("envelope: missing attributes default to 0", () => {
  const page = parseListContent(`<listContent></listContent>`);
  assert.equal(page.listLength, 0);
  assert.equal(page.listOffset, 0);
});

test("isListXml distinguishes a browse response from guidata", () => {
  assert.equal(isListXml(`<listContent listLength="1"></listContent>`), true);
  assert.equal(isListXml(`<update priority="0"></update>`), false);
});

test("element row: listButton with title and a ListAction onClick", () => {
  const page = parseListContent(fixture("element"));
  const rows = page.rows.filter((r) => r.tag === "listButton");
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.attrs.id, "7");
  const title = row.children.find((c) => c.tag === "textView");
  assert.equal(title?.attrs.text, "Living Room");
  const click = row.events.find((e) => e.type === "onClick");
  assert.equal(click?.callback, "TriggerAction");
  assert.deepEqual(actionToCommand(click!.params[0]), {
    command: "ListAction",
    params: ["click", "7"],
  });
});

test("element row with image: subLabel, image and right icon are children", () => {
  const page = parseListContent(fixture("element-image"));
  const row = page.rows.find((r) => r.tag === "listButton")!;
  const texts = row.children.filter((c) => c.tag === "textView").map((c) => c.attrs.text);
  assert.deepEqual(texts, ["Test Album", "Test Artist"]);
  const img = row.children.find((c) => c.tag === "image");
  assert.equal(img?.attrs.contentId, "/imagecache/album/8.png");
  assert.ok(row.children.some((c) => c.tag === "icon"), "right icon present");

  // Descending into a directory is a ChangeScreen,LIST event.
  const click = row.events.find((e) => e.type === "onClick")!;
  assert.equal(click.callback, "ChangeScreen");
  assert.equal(click.params[0], "LIST");
  assert.equal(click.params[1], "1");
});

test("header row is parsed as a non-interactive listHeader", () => {
  const page = parseListContent(fixture("header"));
  const hdr = page.rows.find((r) => r.tag === "listHeader");
  assert.ok(hdr, "listHeader row present");
  assert.equal(hdr!.attrs.text, "Rooms");
  assert.deepEqual(hdr!.events, []);
});

test("slider row: scrollBar range and SetLevel onValueChange survive", () => {
  const page = parseListContent(fixture("slider"));
  const bar = page.rows
    .flatMap((r) => r.children)
    .find((c) => c.tag === "scrollBar");
  assert.ok(bar, "scrollBar present");
  assert.equal(bar!.attrs.value, "45");
  assert.equal(bar!.attrs.minValue, "0");
  assert.equal(bar!.attrs.maxValue, "100");

  const change = bar!.events.find((e) => e.type === "onValueChange");
  assert.ok(change, "onValueChange must be an event, not a child element");
  assert.equal(change!.callback, "TriggerAction");
  assert.ok(change!.params[0].startsWith(`SetLevel${RS}10${RS}`));
});

test("spinner row: left/right ListAction verbs", () => {
  const page = parseListContent(fixture("spinner"));
  const verbs = page.rows
    .flatMap((r) => r.children)
    .flatMap((c) => c.events)
    .map((e) => actionToCommand(e.params[0]).params[0]);
  assert.deepEqual(verbs.sort(), ["leftClick", "rightClick"]);
});

test("empty directory renders a row rather than nothing", () => {
  const page = parseListContent(fixture("empty"));
  assert.equal(page.rows.length, 1);
  assert.match(
    page.rows[0].children.find((c) => c.tag === "textView")?.attrs.text ?? "",
    /No items found/,
  );
});

// Any list* tag is a row: an empty directory can come back as <listText>.
test("an unforeseen list* row kind still parses", () => {
  const page = parseListContent(
    `<listContent listLength="1" listOffset="0">`
    + `<listText id="List.Static_0" backgroundColor="#FF141414">`
    + `<textView text="No results found" x="20" y="27" width="440"/></listText>`
    + `</listContent>`,
  );
  assert.equal(page.rows.length, 1, "listText is a row");
  assert.equal(page.rows[0].tag, "listText");
  assert.equal(page.rows[0].children[0].attrs.text, "No results found");
});

test("a nested listContent is not mistaken for a row", () => {
  const page = parseListContent(`<listContent listLength="0"><listContent/></listContent>`);
  assert.deepEqual(page.rows, [], "the envelope tag is excluded from the list* prefix match");
});

test("non-list children are still ignored", () => {
  const page = parseListContent(
    `<listContent listLength="1"><header height="100"/><listItem id="1"/><textView text="stray"/></listContent>`,
  );
  assert.deepEqual(page.rows.map((r) => r.tag), ["listItem"]);
  assert.ok(page.header, "header is captured separately, not as a row");
});

test("every fixture parses and yields at least one row", () => {
  for (const name of ALL_FIXTURES) {
    const page = parseListContent(fixture(name));
    assert.ok(page.rows.length > 0, `${name}: expected rows`);
  }
});

test("rows are flow-positioned, not absolute", () => {
  const html = renderList(parseListContent(fixture("element")));
  const row = /<div class="el listButton[^"]*" style="([^"]*)"/.exec(html);
  assert.ok(row, "listButton rendered");
  assert.ok(!/position:absolute/.test(row![1]), "row must not be absolutely positioned");
  assert.match(row![1], /position:relative/, "row anchors its children");
  assert.match(row![1], /height:120px/);
});

test("row children stay absolutely positioned against the row", () => {
  const html = renderList(parseListContent(fixture("element")));
  const idx = html.indexOf("Living Room");
  const before = html.slice(0, idx);
  // The text sits in an inner span (the truncation target).
  const child = /<div class="el textView"[^>]*style="([^"]*)"[^>]*><span class="t">$/.exec(before.slice(-400));
  assert.ok(child, "textView rendered before its text");
  assert.match(child![1], /position:absolute/);
  assert.match(child![1], /left:20px/);
});

test("scrollBar renders a range input with the right bounds", () => {
  const html = renderList(parseListContent(fixture("slider")));
  assert.match(html, /<input[^>]*type="range"/);
  assert.match(html, /min="0"/);
  assert.match(html, /max="100"/);
  assert.match(html, /value="45"/);
  assert.match(html, /data-events=/, "SetLevel must reach the DOM");
});

test("renderList emits the header and honours ARGB row colors", () => {
  const html = renderList(parseListContent(fixture("element")));
  assert.match(html, /rgba\(20,20,20,1\.000\)/, "#FF141414 background");
  assert.match(html, /class="el header"/);
});

// Security: tag names are permissive and land inside class="…"; a hostile
// controller must not be able to break out of the attribute and run script.
test("a malicious tag name cannot break out of the class attribute", () => {
  const html = renderList(parseListContent(
    `<listContent><listItem><a"onload=alert(1) x="1"/></listItem></listContent>`,
  ));
  // Check the quote, not the text: `onload=alert(1)` survives inside the
  // escaped value.
  assert.ok(!/"onload=/.test(html), `attribute injection: ${html}`);
  assert.match(html, /class="el a&quot;onload=alert\(1\)"/, "tag is escaped, not stripped");
});

test("text content is escaped, not interpolated", () => {
  const html = renderList(parseListContent(
    `<listContent><listItem><textView text="&lt;img src=x onerror=alert(1)&gt;"/></listItem></listContent>`,
  ));
  assert.ok(!/<img/.test(html), "must not emit a real element");
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test("every fixture renders without throwing", () => {
  for (const name of ALL_FIXTURES) {
    assert.equal(typeof renderList(parseListContent(fixture(name))), "string", name);
  }
});

const pageOf = (listOffset: number, listLength: number, ids: string[]) => ({
  listLength, listOffset,
  rows: ids.map((id) => ({ tag: "listButton" as const, attrs: { id }, children: [], events: [] })),
});

test("windows merge in offset order regardless of arrival order", () => {
  let s = emptyListState();
  s = mergeWindow(s, pageOf(50, 150, ["c", "d"]));
  s = mergeWindow(s, pageOf(0, 150, ["a", "b"]));
  assert.deepEqual(renderedRows(s).map((r) => r.attrs.id), ["a", "b", "c", "d"]);
});

test("re-fetching a window replaces it rather than duplicating", () => {
  let s = emptyListState();
  s = mergeWindow(s, pageOf(0, 10, ["a", "b"]));
  s = mergeWindow(s, pageOf(0, 10, ["a2", "b2"]));
  assert.deepEqual(renderedRows(s).map((r) => r.attrs.id), ["a2", "b2"]);
});

test("a shrinking listLength drops windows past the new end", () => {
  let s = emptyListState();
  s = mergeWindow(s, pageOf(0, 100, ["a"]));
  s = mergeWindow(s, pageOf(50, 100, ["b"]));
  s = mergeWindow(s, pageOf(0, 10, ["a"]));
  assert.equal(s.listLength, 10);
  assert.deepEqual(renderedRows(s).map((r) => r.attrs.id), ["a"], "offset-50 window is stale");
});

test("nextOffset walks forward and stops at the end", () => {
  let s = emptyListState();
  s = mergeWindow(s, pageOf(0, 120, Array(50).fill("x")));
  assert.equal(nextOffset(s, 50), 50);
  s = mergeWindow(s, pageOf(50, 120, Array(50).fill("x")));
  assert.equal(nextOffset(s, 50), 100);
  s = mergeWindow(s, pageOf(100, 120, Array(20).fill("x")));
  assert.equal(nextOffset(s, 50), null, "directory exhausted");
});

test("nextOffset is null for an empty directory", () => {
  const s = mergeWindow(emptyListState(), pageOf(0, 0, []));
  assert.equal(nextOffset(s, 50), null);
});

test("real captured roomlist.xml parses (skipped without a capture)", { skip: !existsSync(new URL("../capture/roomlist.xml", import.meta.url)) }, () => {
  const xml = readFileSync(new URL("../capture/roomlist.xml", import.meta.url), "utf8");
  const page = parseListContent(xml);
  assert.equal(page.listOffset, 0);
  assert.equal(page.rows.length, page.listLength, "all rows fit in one page");
  assert.ok(page.rows.every((r) => r.tag === "listButton"), "rooms are selectable");
  for (const row of page.rows) {
    const click = row.events.find((e) => e.type === "onClick");
    assert.equal(click?.callback, "FTUEInteraction");
    assert.match(click!.params[0], /\/tr2\/[a-f0-9]+\/setup\/\d+$/);
  }
});

// The header carries the back button; rows drawn at top:0 would cover it.
test("rows start below the header, not on top of it", () => {
  const page = {
    listLength: 1, listOffset: 0,
    header: { tag: "header", attrs: { height: "100" }, children: [
      { tag: "button", attrs: { x: "0", y: "0", width: "92", height: "100" }, children: [], events: [] },
    ], events: [] },
    rows: [{ tag: "listButton" as const, attrs: { height: "160" }, children: [], events: [] }],
  };
  const html = renderList(page as never, {});
  assert.match(html, /class="el listContent" style="top:100px"/, "offset by the header height");

  const noHeader = renderList({ ...page, header: undefined } as never, {});
  assert.match(noHeader, /class="el listContent" style="top:0px"/, "no header, no offset");
});

// Row updates arrive as a push (`<update><listContent><listItem id="…">`)
// with no listLength/listOffset. Merging that as a page would wipe the list;
// rows are swapped in by id instead.
test("replaceRows: swaps pushed rows by id, keeping the rest", () => {
  const row = (id: string, ico: string): ListRow => ({
    tag: "listItem", attrs: { id, height: "158" }, events: [],
    children: [{ tag: "icon", attrs: { icoChar: ico }, children: [], events: [] }],
  });
  const state = mergeWindow(emptyListState(), {
    listLength: 3, listOffset: 0,
    rows: [row("SessionRooms_2", "#E076"), row("SessionRooms_3", "#E065"), row("SessionRooms_4", "#E076")],
  });

  // Office joins: the controller pushes only that row, now carrying the joined icon.
  const next = replaceRows(state, [row("SessionRooms_4", "#E065")]);
  const rows = renderedRows(next);

  assert.equal(next.listLength, 3, "a partial push must not resize the list");
  assert.equal(rows.length, 3, "no rows added or dropped");
  assert.equal(rows[2].children[0].attrs.icoChar, "#E065", "the pushed row replaced its predecessor");
  assert.equal(rows[0].children[0].attrs.icoChar, "#E076", "untouched rows stay as they were");
  assert.equal(rows[1].children[0].attrs.icoChar, "#E065");
});

test("replaceRows: ignores rows that belong to some other list", () => {
  const row = (id: string): ListRow => ({ tag: "listItem", attrs: { id }, children: [], events: [] });
  const state = mergeWindow(emptyListState(), { listLength: 1, listOffset: 0, rows: [row("A")] });

  assert.equal(replaceRows(state, [row("Z")]), state, "unknown ids change nothing at all");
  assert.equal(replaceRows(state, []), state, "and an empty push is a no-op");
});
