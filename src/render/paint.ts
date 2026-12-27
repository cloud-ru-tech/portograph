import type { LineStyle } from '../schema.js';
const LINE_PAINT: Record<LineStyle, {dash?: string; cap?: string}> = {solid:{}, dotted:{dash:'1 3',cap:'round'}, dashed:{dash:'4 4'}, 'short-dashed':{dash:'2 3'}, 'long-dashed':{dash:'6 4'}};
/** Network palette copied from portograph; both exports resolve classes here. */
import { legendClasses } from '../class-style.js';
import {
  NETWORK_THEME, OVERLAY_CLASSES, NETWORK_LINK_CLASSES, NETWORK_PORT_ROLES, NETWORK_PORT_STATUS,
  linkStyleClass, nodeBodyFill, nodeClassPaint, nodeClassStyle, portRolePaint,
  washAssignment, washFillAt, washToken,
} from './network-theme.js';
import type { InputDocument } from '../schema.js';
export const PAINT = NETWORK_THEME.light;
export const RADII = { node: 4, group: 4, pill: 2, tile: 2 };
/** Stroke widths in world pixels for the hand layout exporters and routing checks. */
export const HAND_STROKE_WIDTH = { node: 1.5, link: 1.5 };
export function sheetPaint(input: InputDocument) {
  // A class that sets only text never changes the paint, so that each node has its row in the legend.
  const shown = legendClasses(input);
  const washes = washAssignment(Object.values(input.nodes).map(n => shown(n.class)));
  const node = (value?: string) => {
    const token = washToken(shown(value)), known = nodeClassStyle(token);
    const wash = token === undefined ? undefined : washes.get(token);
    return {
      ...PAINT.node,
      fill: known ? nodeBodyFill(known) : wash === undefined ? PAINT.node.fill : washFillAt(wash),
      ...(known ? nodeClassPaint(known) : { tile: PAINT.tile, glyph: PAINT.glyph, pill: PAINT.pill }),
    };
  };
  const port = (nodeClass?: string, value?: string) => {
    let result = { ...node(nodeClass).pill, opacity: 1, dash: 'none' };
    const tokens = new Set((value ?? '').split(/\s+/));
    for (const [name, style] of NETWORK_PORT_ROLES) if (tokens.has(name)) result = { ...result, ...portRolePaint(style) };
    for (const [name, style] of NETWORK_PORT_STATUS) if (tokens.has(name)) {
      if (style.kind === 'fade') result.opacity = style.opacity;
      else result = { ...result, stroke: style.stroke, dash: style.dash ?? 'none', fill: style.fill ?? result.fill, text: style.text ?? result.text };
    }
    return result;
  };
  const resolveLink = (value?: string) => {
    const style = NETWORK_LINK_CLASSES.find(([name]) => name === (linkStyleClass(value) ?? 'default'))![1];
    const overlay = (value ?? '').split(/\s+/).some(c => OVERLAY_CLASSES.includes(c));
    const styled = linkStyleClass(value) !== undefined;
    const tokens = new Set((value ?? '').split(/\s+/));
    const custom = Object.entries(input.classes ?? {}).filter(([name, style]) => style?.line && tokens.has(name)).at(-1)?.[1].line;
    const pattern = custom ? LINE_PAINT[custom] : {dash:style.dash,cap:style.cap};
    return { pattern, solid: custom === 'solid', stroke: overlay && !styled ? PAINT.overlay.stroke : style.stroke, opacity: overlay ? PAINT.overlay.opacity : 1 };
  };
  const link = (value?: string) => {
    const {pattern,stroke,opacity} = resolveLink(value);
    return {...pattern,stroke,opacity};
  };
  // Automatic themes can supply a pattern later, after the topology is gone.
  const cablePattern = (value?: string) => {
    const {pattern,solid} = resolveLink(value);
    return {dash:pattern.dash, solid:solid || undefined};
  };
  return { node, port, link, cablePattern };
}
