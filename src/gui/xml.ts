// Minimal XML parser for cerebellum's machine-generated XML (elements,
// attributes, text, entities; no namespaces or CDATA). Runs unchanged in Node
// and the browser, with no DOMParser.

export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Concatenated direct text content. */
  text: string;
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|[0-9a-fA-F]{1,6}|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X"
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    const named = ENTITIES[body];
    if (named !== undefined) return named;
    // Bare-hex form list content uses, e.g. `&1E;` for RS. A digit is required
    // so alphabetic bodies that happen to be hex (`&decade;`) stay untouched.
    if (/^[0-9a-fA-F]{1,6}$/.test(body) && /[0-9]/.test(body)) {
      const code = parseInt(body, 16);
      if (Number.isFinite(code) && code > 0) return String.fromCodePoint(code);
    }
    return whole;
  });
}

/** Parse a document and return its root element. */
export function parseXml(src: string): XmlNode {
  let i = 0;
  const root: XmlNode = { tag: "#document", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];

  const top = () => stack[stack.length - 1];

  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;

    if (lt > i) {
      const raw = src.slice(i, lt);
      if (raw.trim()) top().text += decodeEntities(raw);
    }

    // Skip declarations / comments outright.
    if (src.startsWith("<?", lt)) { i = src.indexOf("?>", lt) + 2; continue; }
    if (src.startsWith("<!--", lt)) { i = src.indexOf("-->", lt) + 3; continue; }
    if (src.startsWith("<!", lt)) { i = src.indexOf(">", lt) + 1; continue; }

    if (src[lt + 1] === "/") {
      const end = src.indexOf(">", lt);
      if (stack.length > 1) stack.pop();
      i = end + 1;
      continue;
    }

    const end = findTagEnd(src, lt);
    const inner = src.slice(lt + 1, end);
    const selfClosing = inner.endsWith("/");
    const body = selfClosing ? inner.slice(0, -1) : inner;

    const nameMatch = /^([^\s/>]+)/.exec(body);
    const tag = nameMatch ? nameMatch[1] : "";
    const node: XmlNode = { tag, attrs: parseAttrs(body.slice(tag.length)), children: [], text: "" };
    top().children.push(node);
    if (!selfClosing) stack.push(node);
    i = end + 1;
  }

  return root.children[0] ?? root;
}

/** Find the '>' closing a tag, skipping any inside quoted attribute values. */
function findTagEnd(src: string, start: number): number {
  let quote: string | null = null;
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === ">") return i;
  }
  return src.length - 1;
}

function parseAttrs(s: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s=/]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    attrs[m[1]] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? "");
  }
  return attrs;
}

/** Depth-first walk, including the root. */
export function walk(node: XmlNode, visit: (n: XmlNode, parent?: XmlNode) => void, parent?: XmlNode): void {
  visit(node, parent);
  for (const c of node.children) walk(c, visit, node);
}

/** All descendants with the given tag name. */
export function findAll(node: XmlNode, tag: string): XmlNode[] {
  const out: XmlNode[] = [];
  walk(node, (n) => { if (n.tag === tag) out.push(n); });
  return out;
}
