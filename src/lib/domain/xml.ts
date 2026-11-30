// A tiny, dependency-free XML reader. Tally exports are plain XML with attributes,
// self-closing tags and CDATA — nothing that needs a validating parser, and pulling in
// libxml or fast-xml-parser for one import screen is not worth the dependency surface.
// This is deliberately forgiving: an import that dies on a stray comment teaches the
// user nothing. Structural guesses are reported by the caller as issues instead.
export interface XmlNode {
  /** Local name, lower-cased. The document root is "#document". */
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** Concatenated direct text of this node (not descendants). */
  text: string;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** End of a tag: the first '>' that is not inside a quoted attribute value. */
function findTagEnd(source: string, start: number): number {
  let quote = '';
  for (let i = start + 1; i < source.length; i += 1) {
    const char = source[i];
    if (quote) {
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === '>') return i;
  }
  return source.length; // unterminated tag — treat the rest as the tag
}

function parseAttributes(body: string, node: XmlNode): void {
  const pattern = /([@A-Za-z_:][-.\w:@]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(body))) {
    const key = match[1].toLowerCase();
    const raw = match[3] ?? match[4] ?? match[5] ?? '';
    node.attrs[key] = decodeEntities(raw);
  }
}

export function parseXml(source: string): XmlNode {
  const root: XmlNode = { name: '#document', attrs: {}, children: [], text: '' };
  const clean = source.replace(/^\uFEFF/, '');
  const stack: XmlNode[] = [root];
  let i = 0;

  const addText = (chunk: string) => {
    const value = decodeEntities(chunk);
    if (value.trim()) stack[stack.length - 1].text += value;
  };

  while (i < clean.length) {
    const lt = clean.indexOf('<', i);
    if (lt < 0) {
      addText(clean.slice(i));
      break;
    }
    if (lt > i) addText(clean.slice(i, lt));

    if (clean.startsWith('<!--', lt)) {
      const close = clean.indexOf('-->', lt + 4);
      i = close < 0 ? clean.length : close + 3;
      continue;
    }
    if (clean.startsWith('<![CDATA[', lt)) {
      const close = clean.indexOf(']]>', lt + 9);
      const body = close < 0 ? clean.slice(lt + 9) : clean.slice(lt + 9, close);
      stack[stack.length - 1].text += body;
      i = close < 0 ? clean.length : close + 3;
      continue;
    }
    if (clean.startsWith('<?', lt) || clean.startsWith('<!', lt)) {
      const close = clean.indexOf('>', lt);
      i = close < 0 ? clean.length : close + 1;
      continue;
    }

    const end = findTagEnd(clean, lt);
    let body = clean.slice(lt + 1, end).trim();
    i = end + 1;

    if (body.startsWith('/')) {
      const name = body.slice(1).trim().toLowerCase().replace(/\.list$/, '');
      for (let depth = stack.length - 1; depth > 0; depth -= 1) {
        if (stack[depth].name === name) {
          stack.length = depth;
          break;
        }
      }
      continue;
    }

    let selfClosing = false;
    if (body.endsWith('/')) {
      selfClosing = true;
      body = body.slice(0, -1).trim();
    }
    const nameMatch = /^[@A-Za-z_:][-.\w:@]*/.exec(body);
    if (!nameMatch) continue; // "<3" in a narration is not a tag
    // Tally's import envelope suffixes repeating collections with ".LIST"; the name is
    // otherwise the same object, so normalise it once here.
    const node: XmlNode = {
      name: nameMatch[0].toLowerCase().replace(/\.list$/, ''),
      attrs: {},
      children: [],
      text: '',
    };
    parseAttributes(body.slice(nameMatch[0].length), node);
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }

  return root;
}

/** Attribute lookup that ignores Tally's "@" prefix and any casing. */
export function attr(node: XmlNode | null | undefined, ...names: string[]): string {
  if (!node) return '';
  for (const candidate of names) {
    const wanted = candidate.replace(/^@/, '').toLowerCase();
    const direct = node.attrs[wanted] ?? node.attrs[`@${wanted}`];
    if (direct != null && direct !== '') return direct;
  }
  return '';
}

/** First child with this local name (depth 1). */
export function child(node: XmlNode | null | undefined, name: string): XmlNode | null {
  if (!node) return null;
  const wanted = name.toLowerCase();
  return node.children.find((entry) => entry.name === wanted) ?? null;
}

/** Direct-child text, then attribute of the same name — Tally uses both styles. */
export function field(node: XmlNode | null | undefined, name: string): string {
  if (!node) return '';
  const wanted = name.toLowerCase();
  const el = child(node, wanted);
  if (el) return (el.text || attr(el, 'value') || '').trim();
  return attr(node, wanted).trim();
}

/** Every descendant with this local name, in document order. */
export function descendants(node: XmlNode | null | undefined, name: string, into: XmlNode[] = []): XmlNode[] {
  if (!node) return into;
  const wanted = name.toLowerCase();
  for (const entry of node.children) {
    if (entry.name === wanted) into.push(entry);
    descendants(entry, wanted, into);
  }
  return into;
}

/** Children of `node` whose given/attribute name matches — Tally master collections
 *  hold <item> wrappers that carry the real object name in @name or as a child. */
export function childrenNamed(node: XmlNode | null | undefined, name: string): XmlNode[] {
  if (!node) return [];
  const wanted = name.toLowerCase();
  return node.children.filter(
    (entry) =>
      entry.name === wanted ||
      attr(entry, 'name').toLowerCase() === wanted ||
      child(entry, wanted) !== null,
  );
}
