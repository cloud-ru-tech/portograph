import { digest } from './digest.js';
import { sameTopology } from './topology.js';
import type { InputDocument } from '../schema.js';
import type { Drawing } from './types.js';

/** The digests of the file that each restored drawing came from. Only `restoreAutoLayout` writes a record. */
const files = new WeakMap<Drawing, { topology: unknown; geometry: string }>();

export function rememberReplay(drawing: Drawing, topology: unknown, geometry: string) {
  files.set(drawing, { topology, geometry });
}

/** Whether `drawing` is the object that a restore returned, with the geometry of its file, for the topology
 * of its file. Then an unnamed group end keeps the side that an earlier version gave it (`checkFrameSides`,
 * evaluate.ts), also when the drawing is scored or saved again. No caller can state this: a fresh drawing, a
 * copy, an edited drawing and another topology are all checked as new. */
export function isReplay(doc: InputDocument, drawing: Drawing): boolean {
  const file = files.get(drawing);
  return !!file && file.geometry === digest(drawing) && sameTopology(file.topology, doc);
}
