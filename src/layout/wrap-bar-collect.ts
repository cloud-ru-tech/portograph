import type { WrapInput } from '../model/layout.js';

type Refused = NonNullable<WrapInput['refused']>[number];

let sink: Refused[] | undefined;

/**
 * Restore of a rejected checkpoint: run its ordinary checks to the end and keep each bar refusal the row-wrap check raises there.
 * Only the restore of a stored stem or slot refusal calls this. A placement run never collects.
 */
export function collectingWrapBarFaults<T>(run: () => T): { value: T; faults: Refused[] } {
  const outer = sink, faults: Refused[] = [];
  sink = faults;
  try {
    return { value: run(), faults };
  } finally {
    sink = outer;
  }
}

/** Give the refusal to a restore that collects. False: the caller refuses or fails as usual. */
export function collectWrapBarFault(entry: Refused): boolean {
  if (sink === undefined) return false;
  sink.push(entry);
  return true;
}
