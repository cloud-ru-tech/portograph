import { firstDifference, valueText } from '../input-difference.js';
import type { InputDocument } from '../schema.js';
import { sizeOnFace } from './place.js';
import type { Drawing, Network } from './types.js';

/** Why a saved layout does not belong to `doc`: the first input path that differs. */
export function topologyDifference(saved: unknown, doc: InputDocument): string {
  const found = firstDifference(saved, doc);
  // The topology digest differs, but the two topologies do not: the digest itself is wrong.
  if (!found) return 'its topology digest is damaged or modified';
  return `${found.path} is ${valueText(found.before)} in the saved layout and ${valueText(found.after)} in the input`;
}

/** The first field that the input measures or decides and that the drawing holds with another value,
 * with the name of its object. Undefined when these fields agree; then the geometry alone is wrong. */
export function measuredDifference(net: Network, drawing: Drawing): string | undefined {
  const compare = (what: string, saved: object | undefined, expected: object) => {
    const found = saved ? firstDifference(saved, expected, '') : { path: '', before: undefined, after: expected };
    return found && `${what}${found.path && ' ' + found.path.slice(1)} is ${valueText(found.before)} in the drawing, and the input gives ${valueText(found.after)}`;
  };
  const items = new Map(drawing.items.map(b => [b.id, b]));
  for (const { id, kind, parent, class: cls, title, description, contentStyle, stackedIcon, cardIcon } of net.items) {
    const b = items.get(id);
    const text = compare(`${kind} ${id}`, b && { kind: b.kind, parent: b.parent, class: b.class, title: b.title, description: b.description,
      contentStyle: b.contentStyle, stackedIcon: b.stackedIcon, cardIcon: b.cardIcon },
    { kind, parent, class: cls, title, description, contentStyle, stackedIcon, cardIcon });
    if (text) return text;
  }
  const pins = new Map(drawing.pins.map(p => [p.id, p]));
  for (const pin of net.pins) {
    const p = pins.get(pin.id), { w, h } = sizeOnFace(pin, p?.side ?? 'N', p?.textRotation === -90);
    const text = compare(`port ${pin.id}`, p && { owner: p.owner, kind: p.kind, active: p.active, class: p.class, label: p.label, labelStyle: p.labelStyle, w: p.w, h: p.h },
      { owner: pin.owner, kind: pin.kind, active: pin.active, class: pin.class, label: pin.label, labelStyle: pin.labelStyle, w, h });
    if (text) return text;
  }
  return undefined;
}
