// Objects of one edit that take their size, place or seat one after the other: the order must not cost a drawing at level 1. From the
// sixth review. Every test failed before the corrections, but the ones that say so.
import { describe, expect, it } from 'vitest';
import { autoLayout, parseTopology, placementReport, restoreFinalLayout, saveAutoLayout } from '../src/index.js';
import type { InputDocument } from '../src/schema.js';

const doc = (text: string) => parseTopology('portograph: 3\n' + text);
function edit(before: InputDocument, after: InputDocument) {
  const old = autoLayout(before).recommended.drawing, { recommended: { drawing }, incremental } = autoLayout(after, { previous: saveAutoLayout(before, old), incremental: true });
  restoreFinalLayout(saveAutoLayout(after, drawing));
  return { old, drawing, report: incremental! };
}
/** A drawing at level 1 that keeps the linked ports, every required relation and each node out of `may`. */
function still({ report, drawing }: ReturnType<typeof edit>, after: InputDocument, may: readonly string[]) {
  expect(report.level).toBe(1);
  expect(report.gain).toBeUndefined();
  expect(report.movedNodes.map(n => n.id).filter(id => !may.includes(id))).toEqual([]);
  expect(report.movedPorts.filter(p => p.cause !== 'grown')).toEqual([]);
  expect(placementReport(after, drawing).filter(r => !r.held)).toEqual([]);
}
const lines = (...text: string[]) => `label: "${text.join('\\n')}", `;

describe.each([[['a', 'b']], [['b', 'a']]])('two boxes of a row above a linked node, in the file order %s', order => {
  const sheet = (names: Record<string, string>) => doc(`sheet: {flow: TB}\nnodes: {${order.map(id => `${id}: {${names[id] ?? ''}ports: [p]}`).join(', ')}, c: {}}\nlinks: [[b.p, c]]\nplacement: [{sameRow: [a, b]}, {above: [b, c]}]`);
  it.each([
    ['one box gets wider too', lines('Willow Bay', 'A2', 'A3'), lines('B1', 'B2', 'B3')],
    ['both get wider and higher', lines('a', 'and more', 'and more'), lines('b', 'and more', 'and more')],
    ['the other box has more lines', lines('Willow Bay', '2', '3', '4', '5'), lines('b', '2', '3')],
    ['the linked box has more lines', lines('a', '2', '3'), lines('b', '2', '3', '4')],
  ])('keep the linked port and its route: %s', (_name, a, b) => {
    const after = sheet({ a, b }), result = edit(sheet({}), after), { old, drawing, report } = result;
    still(result, after, ['a', 'b']);
    expect(report.reroutedLinks).toEqual([]);
    const port = (d: typeof old) => { const p = d.pins.find(q => q.id === 'b.p')!; return [p.side, p.x, p.y]; };
    expect(port(drawing)).toEqual(port(old));
    expect(drawing.links.map(w => w.points)).toEqual(old.links.map(w => w.points));
  });
});

it('grows three boxes of a row together, also the ones that need less', () => {
  const sheet = (a: string, b: string, c: string) => doc(`sheet: {flow: TB}\nnodes: {a: {${a}ports: []}, b: {${b}ports: []}, c: {${c}ports: [p]}, d: {}}\nlinks: [[c.p, d]]\nplacement: [{sameRow: [a, b, c]}, {above: [c, d]}]`);
  const after = sheet(lines('Willow Bay', '2', '3'), lines('b', 'and more', 'c'), lines('c', '2', '3')), result = edit(sheet('', '', ''), after);
  still(result, after, ['a', 'b', 'c']);
  expect(result.report.reroutedLinks).toEqual([]);
});

it('grows a box of a row to the height that the box under another node needs', () => {
  const sheet = (a: string, b: string, c: string, placement = '') => doc(`sheet: {flow: LR}\nnodes: {a: {${a}ports: [p]}, b: {${b}ports: [p, {name: q, label: ge-0/0/1}]}, c: {${c}ports: []}}\nlinks: [[a, b.p]]${placement}`);
  const after = sheet(lines('a', 'b', 'c'), lines('a', 'b', 'c', 'd', 'e'), lines('a much longer name', 'b'), '\nplacement: [{sameRow: [a, b]}, {above: [c, b]}]');
  still(edit(sheet('', '', ''), after), after, ['a', 'b', 'c']);
});

// This one passed before: only the first order of the boxes is worse here, so the second one must follow.
it('grows the boxes once more in the reverse order before a linked port moves', () => {
  const sheet = (a: string, b: string, e: string, placement = '') => doc(`sheet: {flow: TB}\nnodes: {a: {${a}ports: []}, b: {${b}ports: [{name: p0, label: ge-0/0/0}]}, c: {}, d: {ports: [p0, p1]}, e: {${e}ports: [p0]}}\nlinks: [[a, b.p0], [a, c], [b.p0, d.p0]]${placement}`);
  const after = sheet(lines('Willow Bay', '2', '3'), lines('a', 'b', 'c', 'd', 'e'), lines('a', 'and more', 'and more'), '\nplacement: [{above: [a, d]}, {above: [b, e]}]');
  still(edit(sheet('', '', ''), after), after, ['a', 'b', 'e']);
});

describe('two new nodes with a relation', () => {
  it('take places in the row of an old node, the first one before the second has a place', () => {
    const base = 'sheet: {flow: LR}\ngroups: {g: {}, h: {}}\nnodes: {a: {group: h, ports: [p]}, b: {group: g, ports: [p]}, c: {group: h}, d: {group: h}', links = 'links: [[a.p, b.p], [a, c], [c, d]';
    const after = doc(`${base}, y: {${lines('Willow Bay', '2', '3')}ports: []}, z: {group: h, ${lines('a', 'b', 'c')}ports: []}}\n${links}, [a, z]]\nplacement: [{sameRow: [a, b, d]}, {sameRow: [y, z]}, {sameRow: [z, c]}]`);
    still(edit(doc(`${base}}\n${links}]`), after), after, []);
  });
  it('count with an old node whose new link has no end yet', () => {
    const base = 'sheet: {flow: LR}\ngroups: {g: {}}\nnodes: {a: {ports: [p, q]}, b: {group: g, ports: [p, q]}, c: {ports: [{name: p, label: ge-0/0/0}, q]}', links = 'links: [[a, b], [b, c.q]';
    const after = doc(`${base}, y: {group: g, ${lines('a', 'b', 'c', 'd', 'e')}ports: []}, z: {${lines('a', 'b', 'c')}ports: []}}\n${links}, [c, y], [c, z], [a, z]]\nplacement: [{above: [z, y]}, {sameRow: [z, a]}]`);
    still(edit(doc(`${base}}\n${links}]`), after), after, []);
  });
  it('take their places in the reverse order when the first one cannot know the other', () => {
    const base = 'sheet: {flow: TB}\ngroups: {g: {}}\nnodes: {a: {group: g, ports: [p, q]}, b: {group: g}, c: {group: g, ports: [p]}, d: {ports: [p, q]}', links = 'links: [[a, d.q]]';
    const after = doc(`${base}, y: {${lines('a', 'and more', 'and more')}ports: []}, z: {group: g, label: x}}\n${links}\nplacement: [{above: [y, z]}]`);
    still(edit(doc(`${base}}\n${links}`), after), after, []);
  });
  it('look at the free room in the reverse order too', () => {
    const base = 'sheet: {flow: TB}\ngroups: {g: {}, h: {}}\nnodes: {a: {ports: [{name: p, label: ge-0/0/0}]}, b: {group: h, ports: [p0, p1]}, c: {}, d: {}', links = 'links: [[a.p, b.p1], [b.p0, c], [b.p0, d]';
    const after = doc(`${base}, y: {group: g, ${lines('a', 'and more', 'and more')}ports: []}, z: {${lines('Willow Bay', '2', '3')}ports: []}}\n${links}, [d, y], [a, y], [d, z], [d, z]]\nplacement: [{sameRow: [y, z]}, {sameRow: [z, b]}]`);
    still(edit(doc(`${base}}\n${links}]`), after), after, []);
  });
});

it('keeps a seat of each side for the new ports of one node', () => {
  const base = (more: string) => `sheet: {flow: LR}\nnodes: {a: {}, b: {ports: [p, q${more}]}, c: {}, d: {}, e: {}}\nlinks: [[b.p, e]`;
  const after = doc(base(', {name: r, label: "1"}, {name: s, label: ge-0/0/1}, {name: t, label: ge-0/0/1}') + ', [b.r, e], [b.s, c], [b.t, a]]'), { report } = edit(doc(base('') + ']'), after);
  expect(report).toMatchObject({ level: 1, movedNodes: [] });
  expect(report.movedPorts.map(p => p.id)).not.toContain('b.p');
});

it('keeps a seat that an idle port gives up beside the free ones', () => {
  const base = (more: string) => `sheet: {flow: LR}\ngroups: {g: {}, h: {}}\nnodes: {a: {group: h, ports: [p]}, b: {group: g, ports: [p0, p1]}, c: {group: h, ports: [{name: p0, label: ge-0/0/0}, p1${more}]}}\nlinks: [[a, b.p1], [b.p0, c]`;
  const after = doc(base(', {name: r, label: ge-0/0/1}, {name: s, label: "1"}, {name: t, label: Ethernet1/49}') + ', [c.r, a], [c.s, a], [c.t, a]]'), { report } = edit(doc(base('') + ']'), after);
  expect(report).toMatchObject({ level: 1, movedNodes: [] });
  expect(report.reroutedLinks.filter(l => l.cause !== 'new')).toEqual([]);
});
