import { measureText, type TextStyle } from './index.js';

// Keep a line of text within about six minimum node heights (6 × 36 px).
// At 11 px bold, 28 Verdana zero advances are 219 px. Scale with the font.
const DEFAULT_NODE_LABEL_WRAP = 28;

/** Replace one ordinary space per break. Tabs, no-break spaces and punctuation
 * belong to the word. Leave extra spaces in a run on the preceding line. */
export function wrapNodeLabel(text: string, style: TextStyle, columns = DEFAULT_NODE_LABEL_WRAP): string {
  if (!columns || !text.includes(' ')) return text;
  const width = (s: string) => measureText(s, style).width;
  const space = width(' ');
  const limit = columns * width('0');
  if (width(text) <= limit) return text;

  return text.split(/(\r\n|\r|\n)/).map(line => {
    if (width(line) <= limit) return line;
    const words: string[] = [];
    let start = 0;
    for (const gap of line.matchAll(/ +/g)) {
      const end = gap.index + gap[0].length;
      if (gap.index === 0 || end === line.length) continue;
      words.push(line.slice(start, end - 1));
      start = end;
    }
    words.push(line.slice(start));

    // Greedy packing gives the minimum line count. In one backward pass
    // move trailing words to the next line only while the wider line shrinks.
    // Ties keep the earlier break decision. Each word moves at most once.
    const widths = words.map(width);
    const lines: { first: number; width: number }[] = [];
    for (const [i, w] of widths.entries()) {
      const last = lines.at(-1);
      if (!last || last.width + space + w > limit) lines.push({ first: i, width: w });
      else last.width += space + w;
    }
    for (let i = lines.length - 1; i > 0; i--) {
      const left = lines[i - 1]!, right = lines[i]!;
      while (right.first > left.first + 1) {
        const move = space + widths[right.first - 1]!;
        if (right.width + move >= left.width) break;
        left.width -= move;
        right.width += move;
        right.first--;
      }
    }
    return lines.map(({first}, i) => words.slice(first, lines[i + 1]?.first).join(' ')).join('\n');
  }).join('');
}
