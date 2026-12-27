import { describe, expect, it } from 'vitest';
import { frameEnds, leavesInward, onFrame } from '../src/attachment.js';
import { makeNetwork, parse } from '../src/index.js';

// Campus holds hall and yard; hall holds the room with the shelf; pine and oak are a duo in the hall.
const doc = parse(`portograph: 3
groups:
  campus: {}
  hall: {parent: campus}
  room: {parent: hall}
  yard: {parent: campus}
  far: {}
nodes:
  lamp: {group: hall}
  shelf: {group: room}
  pine: {group: hall}
  oak: {group: hall}
  gate: {group: yard}
  boat: {}
duos: {trees: {nodes: [pine, oak]}}
links: [[lamp, hall], [pine, oak], [boat, gate], [shelf, lamp]]
`);
const items = makeNetwork(doc).items;

describe('the side of a link end on a frame', () => {
  // Each row is an end on the frame of the first group, and the owner of the other end.
  it.each([
    ['a member', 'hall', 'lamp', true],
    ['a node outside every group', 'hall', 'boat', false],
    ['a deep descendant', 'campus', 'shelf', true],
    ['an ancestor', 'room', 'campus', false],
    ['a member of an ancestor', 'room', 'lamp', false],
    ['a sibling group', 'hall', 'yard', false],
    ['a member of a sibling', 'hall', 'gate', false],
    ['a group at the root', 'hall', 'far', false],
    ['the same group', 'hall', 'hall', true],
    ['the port of a nested group, seen from its parent', 'hall', 'room', true],
    ['the port of the parent, seen from the nested group', 'room', 'hall', false],
    ['a member in a duo', 'hall', 'pine', true],
    ['a member in a duo, seen from an ancestor', 'campus', 'oak', true],
    ['a member in a duo of another group', 'yard', 'pine', false],
  ])('%s: %s to %s leaves inward: %s', (_name, frame, other, inward) => {
    const parents = new Map(items.map(b => [b.id, b.parent]));
    expect(leavesInward(frame, other, id => parents.get(id))).toBe(inward);
    // The hand path has no duo level: the group of a node is its parent.
    const authored = (id: string) => doc.nodes[id] ? doc.nodes[id]!.group || undefined : doc.groups[id]?.parent;
    expect(leavesInward(frame, other, authored)).toBe(inward);
    expect(frameEnds(items).inward({ owner: frame }, { owner: other })).toBe(inward);
    // The order of the records has no meaning (R3).
    expect(frameEnds([...items].reverse()).inward({ owner: frame }, { owner: other })).toBe(inward);
  });

  it('has a duo level between the member and its group in the network', () => {
    expect(items.find(b => b.id === 'pine')!.parent).not.toBe('hall');
  });

  it('is a fact of the owner, for a dot and for a named port', () => {
    const ends = frameEnds(items);
    expect(onFrame({ kind: 'group' })).toBe(true);
    expect(onFrame({ kind: 'node' })).toBe(false);
    expect(onFrame({ kind: 'mesh' })).toBe(false);
    for (const kind of ['named', 'frame']) expect(ends.onFrame({ owner: 'hall', kind } as { owner: string })).toBe(true);
    for (const kind of ['named', 'anonymous', 'frame']) expect(ends.onFrame({ owner: 'lamp', kind } as { owner: string })).toBe(false);
    // An end that is not on a frame has no inward side, also when both ends have one owner.
    expect(ends.inward({ owner: 'lamp' }, { owner: 'lamp' })).toBe(false);
  });

  it('refuses groups that hold each other', () => {
    const parents: Record<string, string> = { a: 'b', b: 'a' };
    expect(() => leavesInward('c', 'a', id => parents[id])).toThrow('hold each other');
    expect(leavesInward('b', 'a', id => parents[id])).toBe(true);
  });
});
