import { exitSide } from '../layout-file/ends.js';
import type { Side } from '../layout-file/types.js';
import type { Endpoint, InputDocument } from '../schema.js';
import type { RoutePoint } from './types.js';

export const linkEnds = ['from', 'to'] as const;
export type LinkEnd = typeof linkEnds[number];
export const otherEnd: Record<LinkEnd, LinkEnd> = { from: 'to', to: 'from' };
export const endKey = (id: string, which: LinkEnd) => id + '\0' + which;

export interface FramePin {
  port: string;
  /** Shared attachment centre, then the directed pin on the edge of its name box. */
  at: RoutePoint;
  anchor: RoutePoint;
  side: Side;
  exit: Side;
}

export function frameExit(input: InputDocument, end: Extract<Endpoint, { group: string }>, other: Endpoint, side: Side): Side {
  const owner = 'group' in other ? { kind: 'group' as const, id: other.group } : { kind: 'node' as const, id: other.node };
  return exitSide(input, { owner: { kind: 'group', id: end.group }, side }, { owner });
}
