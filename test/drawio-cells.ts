/**
 * A test helper for the draw.io export of a hand layout. A bound cell is an `<object>` (the root a `UserObject`) around
 * an `<mxCell>`: the wrapper holds the `id` and the `label` (docs/drawio-binding-contract.md, section 7). This helper
 * copies them to the inner cell as `id` and `value`, so a test that reads the geometry and the text of a cell by its id
 * finds every cell among the `mxCell` elements. `drawio-hand-binding.test.ts` tests the wrappers themselves.
 */
interface XmlNode {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  getElementsByTagName(name: string): ArrayLike<unknown>;
}

export function bareCells<D extends { getElementsByTagName(name: string): ArrayLike<unknown> }>(doc: D): D {
  for (const tag of ['object', 'UserObject']) {
    for (const wrapper of Array.from(doc.getElementsByTagName(tag)) as XmlNode[]) {
      const cell = wrapper.getElementsByTagName('mxCell')[0] as XmlNode | undefined;
      if (!cell) throw new Error(`a ${tag} ${wrapper.getAttribute('id') ?? ''} has no mxCell`);
      cell.setAttribute('id', wrapper.getAttribute('id') ?? '');
      cell.setAttribute('value', wrapper.getAttribute('label') ?? '');
    }
  }
  return doc;
}
