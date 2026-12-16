/**
 * A small XML reader for test reports (JUnit XML).
 *
 * @remarks
 * Written by hand so that the published package keeps its two runtime dependencies. It reads
 * elements, attributes, text, CDATA sections and the predefined and numeric entities; it skips
 * the declaration, processing instructions, comments and a DOCTYPE without an internal subset.
 * It is not validating: it only checks that tags nest.
 */
export interface XmlElement {
  name: string;
  attributes: Readonly<Record<string, string>>;
  children: XmlElement[];
}

export type XmlParseResult = { root: XmlElement } | { error: string };

const ENTITIES: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** Replaces `&lt;`, `&#10;`, `&#x41;` and the other predefined entities; an unknown one is kept as written. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x")) return codePoint(Number.parseInt(body.slice(2), 16)) ?? whole;
    if (body.startsWith("#")) return codePoint(Number.parseInt(body.slice(1), 10)) ?? whole;
    return ENTITIES[body] ?? whole;
  });
}

function codePoint(value: number): string | undefined {
  return Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : undefined;
}

const NAME = /[A-Za-z_:][-\w.:]*/y;
const SPACE = /\s*/y;
const ATTRIBUTE = /([A-Za-z_:][-\w.:]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;

/**
 * Parses an XML document into its root element.
 * @returns The root element, or why the text is not well-formed enough to read.
 */
export function parseXml(text: string): XmlParseResult {
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const skip = (end: string, what: string): string | undefined => {
    const at = text.indexOf(end, i);
    if (at < 0) return `unterminated ${what}`;
    i = at + end.length;
    return undefined;
  };
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    i = lt;
    if (text.startsWith("<?", i)) {
      const error = skip("?>", "processing instruction");
      if (error) return { error };
      continue;
    }
    if (text.startsWith("<!--", i)) {
      const error = skip("-->", "comment");
      if (error) return { error };
      continue;
    }
    if (text.startsWith("<![CDATA[", i)) {
      const error = skip("]]>", "CDATA section");
      if (error) return { error };
      continue;
    }
    if (text.startsWith("<!", i)) {
      const error = skip(">", "declaration");
      if (error) return { error };
      continue;
    }
    if (text.startsWith("</", i)) {
      NAME.lastIndex = i + 2;
      const m = NAME.exec(text);
      const name = m?.[0];
      const open = stack.pop();
      if (name === undefined || open === undefined || open.name !== name)
        return { error: `unexpected closing tag </${name ?? ""}> at offset ${i}` };
      const error = skip(">", "closing tag");
      if (error) return { error };
      continue;
    }
    NAME.lastIndex = i + 1;
    const m = NAME.exec(text);
    if (m === null) return { error: `invalid tag at offset ${i}` };
    const element: XmlElement = { name: m[0], attributes: {}, children: [] };
    const attributes: Record<string, string> = {};
    let at = NAME.lastIndex;
    let selfClosing = false;
    for (;;) {
      SPACE.lastIndex = at;
      SPACE.exec(text);
      at = SPACE.lastIndex;
      if (text.startsWith("/>", at)) {
        selfClosing = true;
        at += 2;
        break;
      }
      if (text.startsWith(">", at)) {
        at += 1;
        break;
      }
      ATTRIBUTE.lastIndex = at;
      const a = ATTRIBUTE.exec(text);
      if (a === null || a[1] === undefined) return { error: `invalid attribute in <${element.name}> at offset ${at}` };
      attributes[a[1]] = decodeEntities(a[2] ?? a[3] ?? "");
      at = ATTRIBUTE.lastIndex;
    }
    element.attributes = attributes;
    i = at;
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(element);
    else if (root === undefined) root = element;
    else return { error: `a second root element <${element.name}>` };
    if (!selfClosing) stack.push(element);
  }
  const open = stack[stack.length - 1];
  if (open) return { error: `<${open.name}> is not closed` };
  return root ? { root } : { error: "no root element" };
}
