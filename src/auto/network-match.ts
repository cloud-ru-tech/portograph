import { frameEnds } from '../attachment.js';
import { sizeOnFace } from './place.js';
import { knownLabelStyle } from './port-label.js';
import type { Cable, Caption, Item, Network, Pin, Terminal } from './types.js';

/** Whether a drawn body, port or caption is the one that the network measured (CODING_STANDARDS R1). Stage 5 asks
 * whether a field differs, and the message of a refused saved layout names that field. */

const captionFields = ['text', 'font', 'weight', 'lineHeight', 'w', 'h'] as const;

/** The first field of a caption that differs, as `<name>.<field>`. */
export function captionField(expected: Caption | undefined, drawn: Caption | undefined, name: string): string | undefined {
  // The same object is compared too: a drawing can share a caption with its network.
  if (expected === undefined && drawn === undefined) return undefined;
  if (!expected || !drawn) return name;
  for (const field of captionFields) if (expected[field] !== drawn[field]) return `${name}.${field}`;
  return undefined;
}

/** Whether a saved drawing of this input can be older than the explicit solid override (`Cable.solid`), so that the
 * mark is absent. An input with a group port is newer. */
export const olderLines = (net: Pick<Network, 'items' | 'pins'>): boolean => {
  const { onFrame } = frameEnds(net.items);
  return !net.pins.some(p => p.kind === 'named' && onFrame(p));
};

/** A cable's content and measured line flags. Older snapshots can omit the explicit solid override (`olderLines`). */
export function cableField(expected: Cable, drawn: Cable, allowAbsentSolid = false): string | undefined {
  if (drawn.primary !== expected.primary) return 'primary';
  if (drawn.class !== expected.class) return 'class';
  if (drawn.dash !== expected.dash) return 'dash';
  if (drawn.solid !== expected.solid && (!allowAbsentSolid || drawn.solid !== undefined)) return 'solid';
  return captionField(expected.label, drawn.label, 'label');
}

/** The first measured or authored field of a body that differs. */
export function bodyField(expected: Item, b: Item): string | undefined {
  if (b.kind !== expected.kind) return 'kind';
  if (b.parent !== expected.parent) return 'parent';
  if (b.class !== expected.class) return 'class';
  const caption = captionField(expected.title, b.title, 'title') ?? captionField(expected.description, b.description, 'description');
  if (caption) return caption;
  if (b.contentStyle !== expected.contentStyle) return 'contentStyle';
  if (b.icon !== expected.icon) return 'icon';
  if (b.stackedIcon !== expected.stackedIcon) return 'stackedIcon';
  if (b.cardIcon !== expected.cardIcon) return 'cardIcon';
  if (b.role !== expected.role) return 'role';
  if (b.duoId !== expected.duoId) return 'duoId';
  if (b.titleSide !== expected.titleSide) return 'titleSide';
  return JSON.stringify(b.mesh) === JSON.stringify(expected.mesh) ? undefined : 'mesh';
}

/** The box and the turn that `expected` has on the face and in the direction of the drawn port. */
export const placedSize = (expected: Pin, p: Terminal | undefined): { w: number; h: number; textRotation?: -90 } =>
  sizeOnFace(expected, p?.side ?? 'N', p?.textRotation === -90);

/** The first measured or authored field of a port that differs. The turn is before the box, which follows from it. */
export function pinField(expected: Pin, p: Terminal): string | undefined {
  if (p.owner !== expected.owner) return 'owner';
  if (p.kind !== expected.kind) return 'kind';
  if (p.active !== expected.active) return 'active';
  if (p.class !== expected.class) return 'class';
  const caption = captionField(expected.label, p.label, 'label');
  if (caption) return caption;
  if (!knownLabelStyle(p.labelStyle) || p.labelStyle !== expected.labelStyle) return 'labelStyle';
  if (p.turn !== expected.turn) return 'turn';
  // The fan is no part of the box in every case, but a port with a fan is painted in its whole reservation. Every
  // released version stored the number that `makeNetwork` measures.
  if (p.fan !== expected.fan) return 'fan';
  const size = placedSize(expected, p);
  if (p.textRotation !== size.textRotation) return 'textRotation';
  if (p.w !== size.w) return 'w';
  return p.h === size.h ? undefined : 'h';
}
