import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { autoLayout, linkIds, parse, placementReport, stringifyInput } from '../../src/index.js';
import { EDITS, JOINS, edited } from '../../scripts/edit-lib.mjs';

// A sheet with a place for every edit: names that can be shorter, and two parallel links.
const doc = parse(readFileSync('goldens/synthetic/an-edit-keeps-the-devices-that-it-does-not-touch.yaml', 'utf8')
  .replace(/^ {2}([abxy]): \{/gm, '  $1: {label: Device $1, ').replace('links:', 'links:\n  - [a, b]\n  - [a, b]'));
const { drawing } = autoLayout(doc).recommended;

describe('the edits of the edit corpus', () => {
  it.each(EDITS)('%s gives the same valid sheet each time and leaves its input alone', (kind) => {
    const was = structuredClone(doc), once = edited(doc, kind, 'seed 7', linkIds(doc), drawing), twice = edited(doc, kind, 'seed 7', linkIds(doc), drawing);
    expect(once).toBeDefined();
    expect(twice).toEqual(once);
    expect(doc).toEqual(was);
    const text = stringifyInput(once!.doc);
    expect(text).not.toBe(stringifyInput(doc));
    expect(() => parse(text)).not.toThrow();
  });
  it.each(Object.entries(JOINS))('%s has %i single edits of the sheet, each one as it is alone', (kind, count) => {
    const { doc: next, parts, target, origin } = edited(doc, kind, 'seed 7', linkIds(doc), drawing)!, alone = parts!.map((part) => edited(doc, part, 'seed 7', linkIds(doc), drawing)!);
    expect(new Set(parts).size).toBe(count);
    expect(target).toBe(parts!.map((part, i) => `${part} ${alone[i]!.target}`).join(' + '));
    for (const list of ['nodes', 'groups'] as const) for (const edit of alone) for (const id of new Set([...Object.keys(doc[list]), ...Object.keys(edit.doc[list])]))
      if (JSON.stringify(edit.doc[list][id]) !== JSON.stringify(doc[list][id])) expect(next[list][id]).toEqual(edit.doc[list][id]);
    expect(origin.filter((i) => i < 0)).toHaveLength(alone.flatMap((edit) => edit.origin.filter((i) => i < 0)).length);
    expect(doc.links.flatMap((_, i) => (origin.includes(i) ? [] : [i]))).toEqual(doc.links.flatMap((_, i) => (alone.some((edit) => !edit.origin.includes(i)) ? [i] : [])));
  });
  it('replace-related asks for a relation that the place of the removed node meets', () => {
    expect(edited(doc, 'replace-related', 'seed 7', linkIds(doc))).toBeUndefined();
    const { doc: next, target } = edited(doc, 'replace-related', 'seed 7', linkIds(doc), drawing)!, [gone] = target.split(' '), { above } = next.placement!.at(-1) as { above: [string, string] };
    expect(Object.keys(doc.nodes).filter((id) => !(id in next.nodes))).toEqual([gone]);
    expect(next.nodes.added!.group).toBe(doc.nodes[gone!]!.group);
    const [upper, lower] = above.map((id) => drawing.items.find((b) => b.id === (id === 'added' ? gone : id))!);
    expect(upper!.y + upper!.h).toBeLessThanOrEqual(lower!.y);
  });
  it.each(['rename-pair', 'rename-three', 'rename-pair-wide', 'rename-three-wide'])('%s asks for relations that the drawing meets, and gives two of the nodes longer names', (kind) => {
    expect(edited(doc, kind, 'seed 7', linkIds(doc))).toBeUndefined();
    const { doc: next, target } = edited(doc, kind, 'seed 7', linkIds(doc), drawing)!, now = Object.keys(next.nodes).filter((id) => next.nodes[id]!.label !== doc.nodes[id]!.label), added = next.placement!.slice(doc.placement?.length ?? 0);
    expect(now).toHaveLength(2);
    expect(added.length).toBeGreaterThan(0);
    // A relation that the sheet has already is not there two times.
    expect(target.split(' with ')[1]!.split(', ')).toHaveLength(kind.startsWith('rename-pair') ? 1 : 2);
    expect(placementReport({ ...doc, placement: next.placement }, drawing).every((relation) => relation.held)).toBe(true);
    // Only one of the two boxes gets a longer first line in the wide kinds.
    if (kind.endsWith('-wide')) expect(now.filter((id) => String(next.nodes[id]!.label).includes('Willow Bay'))).toHaveLength(1);
  });
});
