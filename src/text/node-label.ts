import { expandTabs, measureText, textAdvance, type TextStyle } from './index.js';

// Keep a line of text within about six minimum node heights (6 × 36 px).
// At 11 px bold, 28 Verdana zero advances are 219 px. Scale with the font.
const DEFAULT_NODE_LABEL_WRAP = 28;

/** Split an authored line only at the last ordinary space of each interior
 * run. Keep tabs intact until after we identify the legal breaks. */
function labelWords(line: string): string[] {
  const words: string[] = [];
  let start = 0;
  for (const gap of line.matchAll(/ +/g)) {
    const end = gap.index + gap[0].length;
    if (gap.index === 0 || end === line.length) continue;
    words.push(line.slice(start, end - 1));
    start = end;
  }
  words.push(line.slice(start));
  return words;
}

/** Validate recorded breaks without choosing new ones. Restore each legal
 * separator to a space for comparison, counting offsets in the saved text:
 * a tab occupies four spaces and each authored line ending occupies one LF.
 * A mismatch leaves the original name for the snapshot check to reject. */
export function savedName(source: string, saved: string | undefined, columns?: number): string {
  const original = measureText(source).lines.join('\n');
  if (saved === original || columns === 0 || typeof saved !== 'string' || saved.length !== original.length) return original;
  const restored = saved.split('');
  let offset = 0;
  for (const line of source.split(/\r\n|\r|\n/)) {
    for (const [i, word] of labelWords(line).entries()) {
      if (i > 0) {
        if (restored[offset] === '\n') restored[offset] = ' ';
        offset++;
      }
      offset += expandTabs(word).length;
    }
    offset++; // authored LF
  }
  return restored.join('') === original ? saved : original;
}

export function wrapNodeLabel(text: string, style: TextStyle, columns = DEFAULT_NODE_LABEL_WRAP,
  measuredWidth?: (s: string) => number): string {
  if (!columns || !text.includes(' ')) return text;
  // Both the limit and the words scale by the same font size. Compare in
  // font units so fractional pixels cannot turn an exact fit into overflow.
  const width = measuredWidth ?? ((s: string) => textAdvance(s, style.weight));
  const space = width(' ');
  const limit = columns * width('0');
  if (width(text) <= limit) return text;

  return text.split(/(\r\n|\r|\n)/).map(line => {
    if (width(line) <= limit) return line;
    const words = labelWords(line);

    // Greedy packing gives the minimum line count. In one backward pass
    // move trailing words to the next line only while the wider line shrinks.
    // Ties keep the earlier break decision. Each word moves at most once.
    // A callback may round or kern a whole line. Only the built-in glyph
    // advances are known to add exactly.
    const lineWidth = (start: number, end: number, sum: number) =>
      measuredWidth ? width(words.slice(start, end).join(' ')) : sum;
    const widths = words.map(width);
    const lines: { first: number; width: number }[] = [];
    for (const [i, w] of widths.entries()) {
      const last = lines.at(-1);
      const packed = last ? lineWidth(last.first, i + 1, last.width + space + w) : w;
      if (!last || packed > limit) lines.push({ first: i, width: w });
      else last.width = packed;
    }
    for (let i = lines.length - 1; i > 0; i--) {
      const left = lines[i - 1]!, right = lines[i]!;
      while (right.first > left.first + 1) {
        const move = space + widths[right.first - 1]!;
        const next = lineWidth(right.first - 1, lines[i + 1]?.first ?? words.length, right.width + move);
        if (next >= left.width) break;
        left.width = lineWidth(left.first, right.first - 1, left.width - move);
        right.width = next;
        right.first--;
      }
    }
    return lines.map(({first}, i) => words.slice(first, lines[i + 1]?.first).join(' ')).join('\n');
  }).join('');
}
