/**
 * A small XML reader for drawio files. It reads elements, attributes and text. It ignores the XML declaration,
 * comments, processing instructions and the DOCTYPE. It is not a validating parser.
 */
export interface XmlElement { name: string; attrs: Record<string, string>; children: XmlElement[]; text: string }

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === '#') return String.fromCodePoint(body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : Number(body.slice(1)));
    return Object.hasOwn(NAMED, body) ? NAMED[body]! : whole;
  });
}

const ATTRIBUTE = /\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const maxElements = 100_000;
const maxDepth = 256;

export function parseXml(text: string): XmlElement {
  const root: XmlElement = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: XmlElement[] = [root];
  let i = 0, count = 0;
  const fail = (message: string): never => { throw new Error(`drawio XML: ${message} at offset ${i}`); };
  while (i < text.length) {
    const open = text.indexOf('<', i);
    const top = stack.at(-1)!;
    if (open < 0) { top.text += decodeEntities(text.slice(i)); break; }
    if (open > i) top.text += decodeEntities(text.slice(i, open));
    i = open;
    if (text.startsWith('<!--', i)) { const end = text.indexOf('-->', i); if (end < 0) fail('comment without end'); i = end + 3; continue; }
    if (text.startsWith('<![CDATA[', i)) { const end = text.indexOf(']]>', i); if (end < 0) fail('CDATA without end'); top.text += text.slice(i + 9, end); i = end + 3; continue; }
    if (text.startsWith('<?', i)) { const end = text.indexOf('?>', i); if (end < 0) fail('processing instruction without end'); i = end + 2; continue; }
    if (text.startsWith('<!', i)) { const end = text.indexOf('>', i); if (end < 0) fail('declaration without end'); i = end + 1; continue; }
    // A tag ends at the first `>` outside a quoted attribute value.
    let end = i + 1, quote = '';
    for (; end < text.length; end++) {
      const ch = text[end]!;
      if (quote) { if (ch === quote) quote = ''; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
    }
    if (end >= text.length) fail('tag without end');
    const body = text.slice(i + 1, end);
    i = end + 1;
    if (body.startsWith('/')) {
      const name = body.slice(1).trim();
      if (stack.length === 1 || top.name !== name) fail(`end tag </${name}> does not match <${top.name}>`);
      stack.pop();
      continue;
    }
    const selfClosing = body.endsWith('/');
    const inner = selfClosing ? body.slice(0, -1) : body;
    const name = /^[^\s/>]+/.exec(inner)?.[0] ?? fail('tag without a name');
    if (++count > maxElements) fail('more than 100000 elements');
    if (stack.length > maxDepth) fail('nesting exceeds 256 levels');
    const attrs: Record<string, string> = Object.create(null);
    // Anchor each match to the previous attribute. Never scan ahead
    // through malformed text for a later name that happens to match.
    const tag = inner.trimEnd();
    ATTRIBUTE.lastIndex = name.length;
    while (ATTRIBUTE.lastIndex < tag.length) {
      const match = ATTRIBUTE.exec(tag) ?? fail('invalid attribute');
      const key = match[1]!;
      if (Object.hasOwn(attrs, key)) fail('duplicate attribute');
      attrs[key] = decodeEntities(match[2] ?? match[3] ?? '');
    }
    const element: XmlElement = { name, attrs, children: [], text: '' };
    top.children.push(element);
    if (!selfClosing) stack.push(element);
  }
  if (stack.length !== 1) fail(`element <${stack.at(-1)!.name}> without end tag`);
  return root;
}

/** All elements below `element` (depth first) with the name. */
export function findAll(element: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  const walk = (e: XmlElement) => { for (const c of e.children) { if (c.name === name) out.push(c); walk(c); } };
  walk(element);
  return out;
}
