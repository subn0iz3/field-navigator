// `<listContent>` (directory browse) -> typed page model.
//
// Shape:
//
//   <listContent listLength="240" listOffset="50">
//     <header …>…back button, title, optional right icon…</header>
//     <listHeader text="Rooms" …/>              section divider, inert
//     <listItem   id="10" height="160">…</listItem>    row with no actions
//     <listButton id="7"  height="120">…</listButton>  row with onClick
//   </listContent>
//
// `listLength` is the TOTAL item count in the directory, not the page size --
// it is what drives paging. `listOffset` is the offset of the first row here.
//
// Rows use gui_xml's element vocabulary, so the renderer handles them unchanged.

import { parseXml, findAll } from "./xml";
import { toElement, type GuiElement, type GuiEvent } from "./guiModel";

export type ListRowTag = string;

/**
 * Any `list*` child of `<listContent>` is a row, by prefix rather than an
 * allowlist: an empty directory can arrive as `<listText>No results found</listText>`.
 */
const isRowTag = (tag: string) => tag.startsWith("list") && tag !== "listContent";

export interface ListRow {
  tag: ListRowTag;
  attrs: Record<string, string>;
  /** Row content: textView / icon / image / button / scrollBar. */
  children: GuiElement[];
  /** Row-level events; `listHeader` never has any. */
  events: GuiEvent[];
}

export interface ListPage {
  /** Total items in the directory, across all pages. */
  listLength: number;
  /** Offset of `rows[0]` within the directory. */
  listOffset: number;
  rows: ListRow[];
  /** The optional screen header (back button, title, right icon). */
  header?: GuiElement;
}

const num = (v: string | undefined) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Cheap discriminator: is this a browse response rather than guidata_xml? */
export function isListXml(xml: string): boolean {
  return /<listContent[\s>]/.test(xml);
}

export function parseListContent(xml: string): ListPage {
  const doc = parseXml(xml);
  const root = doc.tag === "listContent" ? doc : (findAll(doc, "listContent")[0] ?? doc);

  const rows: ListRow[] = [];
  for (const child of root.children) {
    if (!isRowTag(child.tag)) continue;
    const el = toElement(child);
    rows.push({
      tag: child.tag as ListRowTag,
      attrs: el.attrs,
      children: el.children,
      events: el.events,
    });
  }

  const headerNode = root.children.find((c) => c.tag === "header");

  return {
    listLength: num(root.attrs.listLength),
    listOffset: num(root.attrs.listOffset),
    rows,
    header: headerNode ? toElement(headerNode) : undefined,
  };
}
