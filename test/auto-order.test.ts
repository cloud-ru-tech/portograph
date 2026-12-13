import { expect, it } from 'vitest';
import { autoLayout, drawio, parse, restoreFinalLayout, saveAutoLayout, stringifyInput } from '../src/index.js';

it('uses content for placement while retaining source IDs, ordinal ports and frame bindings', () => {
  const groups = ['rack: {parent: room}', 'room: {}'];
  const nodes = ['z: {group: rack, ports: [p, p, spare]}', 'a: {group: room}', 'b: {}'];
  const links = [
    '[z.p#2, a, {id: z, meta: {channel: west}}]',
    '[z.p, a, {id: second}]',
    '[a, b, {id: third}]',
    '[b, rack, {id: fourth}]',
  ];
  function draw(reverse: boolean) {
    const ordered = (items: string[]) => (reverse ? [...items].reverse() : items).join(', ');
    const doc = parse('groups: {' + ordered(groups) + '}\nnodes: {' + ordered(nodes) + '}\nlinks: [' + ordered(links) + ']');
    const before = stringifyInput(doc);
    const {drawing} = autoLayout(doc).recommended;
    expect(stringifyInput(doc)).toEqual(before);
    expect(doc.links[0]!.id).toBe(reverse ? 'fourth' : 'z');
    expect(doc.nodes.z!.ports.map(p => p.name)).toEqual(['p','p','spare']);
    const restored = restoreFinalLayout(saveAutoLayout(doc,drawing));
    const xml = drawio(restored);
    expect(xml).toContain('pg-from="z:p#2"');
    expect(xml).toContain('channel="west"');
    expect(xml).toContain('pg-to="rack"');
    return restored.drawing;
  }
  expect(draw(true)).toEqual(draw(false));
});
