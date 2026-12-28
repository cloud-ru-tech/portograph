import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { linkIds, parse, stringifyInput } from '../../src/index.js';
import { EDITS, JOINS, edited } from '../../scripts/edit-lib.mjs';

// A sheet with a place for every edit: names that can be shorter, and two parallel links.
const doc = parse(readFileSync('goldens/synthetic/an-edit-keeps-the-devices-that-it-does-not-touch.yaml', 'utf8')
  .replace(/^ {2}([abxy]): \{/gm, '  $1: {label: Device $1, ').replace('links:', 'links:\n  - [a, b]\n  - [a, b]'));

describe('the edits of the edit corpus', () => {
  it.each(EDITS)('%s gives the same valid sheet each time and leaves its input alone', (kind) => {
    const was = structuredClone(doc), once = edited(doc, kind, 'seed', linkIds(doc)), twice = edited(doc, kind, 'seed', linkIds(doc));
    expect(once).toBeDefined();
    expect(twice).toEqual(once);
    expect(doc).toEqual(was);
    const text = stringifyInput(once!.doc);
    expect(text).not.toBe(stringifyInput(doc));
    expect(() => parse(text)).not.toThrow();
  });
  it.each(Object.entries(JOINS))('%s has %i single edits of the sheet, each one as it is alone', (kind, count) => {
    const { doc: next, parts, target, origin } = edited(doc, kind, 'seed', linkIds(doc))!, alone = parts!.map((part) => edited(doc, part, 'seed', linkIds(doc))!);
    expect(new Set(parts).size).toBe(count);
    expect(target).toBe(parts!.map((part, i) => `${part} ${alone[i]!.target}`).join(' + '));
    for (const list of ['nodes', 'groups'] as const) for (const edit of alone) for (const id of new Set([...Object.keys(doc[list]), ...Object.keys(edit.doc[list])]))
      if (JSON.stringify(edit.doc[list][id]) !== JSON.stringify(doc[list][id])) expect(next[list][id]).toEqual(edit.doc[list][id]);
    expect(origin.filter((i) => i < 0)).toHaveLength(alone.flatMap((edit) => edit.origin.filter((i) => i < 0)).length);
    expect(doc.links.flatMap((_, i) => (origin.includes(i) ? [] : [i]))).toEqual(doc.links.flatMap((_, i) => (alone.some((edit) => !edit.origin.includes(i)) ? [i] : [])));
  });
});
