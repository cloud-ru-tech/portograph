import type { InputDocument } from './schema.js';
import { displayText } from './text/index.js';
import { resolveNodeIcon } from './node-style.js';
import { sheetPaint } from './render/paint.js';
import { iconPath } from './render/icons.js';

/** The drawn glyph of an icon name: every unknown name draws the same star, so two unknown names are one glyph. */
export const iconGlyph = (icon: string | undefined): string | null => icon === undefined ? null : iconPath(icon);

/** The symbol of a node in the picture: its body and tile paint and its drawn glyph. Two classes with one symbol look the same. */
export function nodeSymbols(input: InputDocument, paint = sheetPaint(input)): (id: string) => string {
  return id => { const node = input.nodes[id]!; return JSON.stringify([paint.node(node.class), iconGlyph(resolveNodeIcon(node))]); };
}

/** The text of a group frame, from the node's group out to the root. */
export function groupTexts(input: InputDocument, id: string): string[] {
  const texts: string[] = [];
  for (let g: string | undefined = input.nodes[id]!.group; g !== undefined; g = input.groups[g]?.parent) texts.push(displayText(input.groups[g]?.label ?? g));
  return texts;
}

/**
 * All that a reader can see of a node: the display text of its label and description, its symbol, the frames around it
 * and the labels and paint of its pills. Two nodes with the same look cannot be told apart in the picture.
 */
export function nodeLooks(input: InputDocument): (id: string, label: string) => string {
  const paint = sheetPaint(input), symbol = nodeSymbols(input, paint);
  return (id, label) => {
    const node = input.nodes[id]!;
    return JSON.stringify([displayText(label), displayText(node.description ?? ''), symbol(id), groupTexts(input, id),
      node.ports.map(p => JSON.stringify([displayText(p.label ?? p.name), paint.port(node.class, p.class)])).sort()]);
  };
}
