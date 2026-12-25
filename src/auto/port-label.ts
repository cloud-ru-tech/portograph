import { PORT_FONT } from '../text/index.js';
import type { Caption, Drawing, Pin } from './types.js';

/** The style of a port label (CODING_STANDARDS R1): the one statement that every reader asks.
 *
 * A *compact* label is painted in a box of its own size, inside the larger routing reservation
 * of its port. The painted box (`visibleTerminal`), the baselines of both exports, the paint of
 * an idle port and the print rules follow from that. The other style is the 10 px bold label of
 * old layouts, which fills its reservation.
 *
 * `Pin.labelStyle` stores the statement. Absent: a version that did not store it made the label,
 * or the label has the present default. Then the recorded font tells the two styles apart, and
 * no third one exists: 9 px regular (`PORT_FONT`) is compact, all else fills its reservation. */
export type LabelStyle = NonNullable<Pin['labelStyle']>;

type Font = Pick<Caption, 'font' | 'weight'>;
/** The present default font of a port label, 9 px regular. */
const isDefault = (c: Font) => c.font === PORT_FONT.fontSize && c.weight === 400;

/** Whether `value` is a known stored style. */
export function knownLabelStyle(value: unknown): value is LabelStyle | undefined {
  return value === undefined || value === 'compact';
}

/** The field of a new compact label: absent at the present default, so that a saved layout
 * without another size keeps its bytes. */
export function labelMark(label: Font): { labelStyle?: LabelStyle } {
  return isDefault(label) ? {} : { labelStyle: 'compact' };
}

/** Whether the port has a compact label. A dot or a frame end has no painted label. */
export function compactLabel(t: Pick<Pin, 'kind' | 'label' | 'labelStyle'>): boolean {
  if (t.kind !== 'named' || !t.label) return false;
  return t.labelStyle === undefined ? isDefault(t.label) : t.labelStyle === 'compact';
}

/** Whether the port has a label of the present default style: 9 px regular with no marker. */
export function defaultLabel(t: Pick<Pin, 'label' | 'labelStyle'>): boolean {
  return t.labelStyle === undefined && t.label !== undefined && isDefault(t.label);
}

/** Whether a drawing is from a version that painted 10 px bold port labels. One version drew the
 * whole file, so every named port must have that style; one label does not decide for the others. */
export function boldLabels(d: Pick<Drawing, 'pins'>): boolean {
  const named = d.pins.filter(p => p.kind === 'named');
  return named.length > 0 && named.every(p => p.labelStyle === undefined && p.label?.font === 10 && p.label.weight === 700);
}
