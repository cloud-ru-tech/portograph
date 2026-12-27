/**
 * A test helper: a valid saved drawing of two frames side by side. The link of two members of `g` runs near the right side
 * of `g`, and its turned label stands in `z`, the frame that draw.io paints after `g`. No layout of the engine gives it.
 */
import { autoLayout, evaluate, makeNetwork } from '../src/auto/index.js';
import { parse } from '../src/input.js';

export function hiddenLabelSheet() {
  const doc = parse('groups: {g: {}, z: {}}\nnodes: {a: {group: g}, b: {group: g}, c: {group: z}}\nlinks: [[a,b,{label: Loop}]]');
  const drawing = autoLayout(doc, { fast: true }).recommended.drawing, wire = drawing.links[0]!;
  const body = (id: string) => drawing.items.find(b => b.id === id)!;
  for (const b of [body('z'), body('c')]) { b.x -= 40; b.titleBox.x -= 40; }
  body('g').w = 81;
  wire.points.splice(1, 0, { x: 43, y: 94 }, { x: 80, y: 94 }, { x: 80, y: 143 }, { x: 43, y: 143 });
  wire.labelSegment = 2;
  wire.labelBox!.x = 84;
  const { errors } = evaluate(makeNetwork(doc), drawing);
  if (errors.length) throw new Error(errors.join('; '));
  return { doc, drawing };
}
