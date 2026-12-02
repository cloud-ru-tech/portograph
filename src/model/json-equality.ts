/** Structural JSON equality: object key order is irrelevant; array order remains significant. */
export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.keys(a), right = Object.keys(b);
  return left.length === right.length && left.every(key => Object.hasOwn(b, key)
    && equal((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/** Compare records by identity. The fresh producer supplies the complete set (R11). */
export function assertSameRecords<T>(stored: readonly T[], expected: readonly T[], idOf: (item: T) => string, message: string): void {
  if (equal(stored, expected)) return;
  if (!Array.isArray(stored)) throw new Error(message);
  const byId = new Map(expected.map(item => [idOf(item), item]));
  const seen = new Set<string>();
  for (const item of stored) {
    const id = idOf(item);
    if (seen.has(id)) throw new Error(message + '. Duplicate record ' + id);
    if (!byId.has(id)) throw new Error(message + '. Unexpected record ' + id);
    seen.add(id);
    if (!equal(item, byId.get(id))) throw new Error(message + '. Record ' + id);
  }
  for (const id of byId.keys()) if (!seen.has(id)) throw new Error(message + '. Missing record ' + id);
}
