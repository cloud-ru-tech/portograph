import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { autoLayout, autoLayoutParallel, IncrementalLayoutError, linkIds, makeNetwork, evaluate, parseTopology, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout, stringifyInput } from '../src/index.js';
import { layoutIncrement } from '../src/auto/incremental/index.js';
import { orderForSearch } from '../src/auto/order.js';
import type { Drawing } from '../src/auto/types.js';

const BEFORE = readFileSync('goldens/synthetic/an-edit-keeps-the-devices-that-it-does-not-touch.yaml', 'utf8');
const AFTER = BEFORE.replace('placement:', '  z: {group: access, ports: [left, right]}\nplacement:')
  + '  - [a.p3, z.left, {id: az}]\n  - [b.p3, z.right, {id: bz}]\n';

const layout = (yaml: string, previous?: string) => {
  const doc = parseTopology(yaml);
  const search = autoLayout(doc, previous === undefined ? {} : { previous, incremental: true });
  const { drawing } = search.recommended;
  // Every result passes the whole check, replays and exports.
  expect(evaluate(makeNetwork(doc), drawing).errors).toEqual([]);
  const saved = saveAutoLayout(doc, drawing), restored = restoreAutoLayout(doc, saved);
  expect(saveAutoLayout(doc, restored)).toBe(saved);
  expect(renderAutoSvg(restored)).toBe(renderAutoSvg(drawing));
  expect(renderAutoDrawio(restored)).toBe(renderAutoDrawio(drawing));
  return { doc, drawing, saved, report: search.incremental };
};
const body = (d: Drawing, id: string) => d.items.find(b => b.id === id)!;
const pin = (d: Drawing, id: string) => d.pins.find(p => p.id === id)!;
const wire = (d: Drawing, id: string) => d.links.find(w => w.id === id)!;
const box = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => ({ x, y, w, h });
const byId = <T extends { id: string }>(list: readonly T[]) => [...list].sort((a, b) => a.id < b.id ? -1 : 1);
/** All boxes, seats and routes, without the order of the lists. */
const geometry = (d: Drawing) => ({ canvas: d.canvas, items: byId(d.items).map(b => [b.id, box(b)]), pins: byId(d.pins).map(p => [p.id, p.side, box(p)]), links: byId(d.links).map(w => [w.id, w.points]) });
const centre = (r: { x: number; y: number; w: number; h: number }) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

describe('incremental layout, example of issue 46', () => {
  const before = layout(BEFORE);
  const after = layout(AFTER, before.saved);

  it('keeps the old nodes, links and linked ports when a device with two uplinks comes', () => {
    expect(after.report?.level).toBe(1);
    for (const id of ['a', 'b', 'x', 'y']) expect(centre(body(after.drawing, id)), id).toEqual(centre(body(before.drawing, id)));
    for (const id of ['ax', 'bx', 'ay', 'by']) {
      expect(wire(after.drawing, id).points, id).toEqual(wire(before.drawing, id).points);
      expect(wire(after.drawing, id).trace, id).toBe(wire(before.drawing, id).trace);
    }
    for (const id of ['a.p1', 'a.p2', 'b.p1', 'b.p2', 'x.left', 'x.right', 'y.left', 'y.right']) {
      const { side, x, y } = pin(before.drawing, id);
      expect(pin(after.drawing, id), id).toMatchObject({ side, x, y });
    }
    // The new device stands in the row of its group.
    expect(centre(body(after.drawing, 'z')).y).toBe(centre(body(after.drawing, 'x')).y);
  });

  it('names each exception with its cause', () => {
    const { report } = after;
    expect(report).toMatchObject({ added: { nodes: ['z'], groups: [], links: ['az', 'bz'] }, movedNodes: [], unreliable: [] });
    expect(report?.removed).toEqual({ nodes: [], groups: [], ports: [], links: [] });
    expect(report?.reroutedLinks).toEqual([{ id: 'az', cause: 'new' }, { id: 'bz', cause: 'new' }]);
    for (const p of report!.movedPorts) expect([p.id, p.cause]).toEqual([expect.stringMatching(/^[ab]\.p3$/), 'spare']);
  });

  it('leaves the gap of a device that goes again', () => {
    const again = layout(BEFORE, after.saved);
    for (const id of ['a', 'b', 'x', 'y', 'fabric', 'access']) expect(box(body(again.drawing, id)), id).toEqual(box(body(after.drawing, id)));
    for (const w of again.drawing.links) expect(w.points, w.id).toEqual(wire(after.drawing, w.id).points);
    expect(again.report).toMatchObject({ level: 1, movedNodes: [], resized: [], movedPorts: [], reroutedLinks: [], removed: { nodes: ['z'], links: ['az', 'bz'] } });
  });

  it('gives the same bytes for the same file and snapshot, and the same geometry for another order of the keys', () => {
    const same = layout(AFTER, after.saved);
    expect(same.saved).toBe(after.saved);
    expect(same.report).toMatchObject({ level: 0, reroutedLinks: [], movedNodes: [], added: { nodes: [], links: [] } });
    expect(layout(AFTER, before.saved).saved).toBe(after.saved);
    const flipped = parseTopology(AFTER), turned = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).reverse());
    flipped.nodes = turned(flipped.nodes); flipped.groups = turned(flipped.groups);
    const other = layout(stringifyInput(flipped), before.saved);
    expect(geometry(other.drawing)).toEqual(geometry(after.drawing));
  });

  it('does not drift in a chain of edits', () => {
    let saved = before.saved;
    for (let round = 0; round < 3; round++) for (const yaml of [AFTER, BEFORE]) {
      const next = layout(yaml, saved);
      for (const id of ['a', 'b', 'x', 'y']) expect(centre(body(next.drawing, id)), id).toEqual(centre(body(before.drawing, id)));
      for (const id of ['ax', 'bx', 'ay', 'by']) expect(wire(next.drawing, id).points, id).toEqual(wire(before.drawing, id).points);
      expect(next.report?.resized.length === 0 || round === 0).toBe(true);
      saved = next.saved;
    }
  });
});

const HUB = `
portograph: 3
nodes:
  core: {label: Core}
  edge: {label: Edge}
  s1: {}
  s2: {}
  s3: {}
links:
  - [core, s1, {id: c1, label: ten}]
  - [core, s2, {id: c2, label: ten}]
  - [core, s3, {id: c3, label: ten}]
  - [edge, s1, {id: e1}]
  - [edge, s3, {id: e3}]
`;

describe('incremental layout, each kind of edit', () => {
  const base = layout(HUB);
  const stands = (next: Drawing, ids: string[], old = base.drawing) => { for (const id of ids) expect(centre(body(next, id)), id).toEqual(centre(body(old, id))); };

  it('keeps the rest when a hub goes', () => {
    const next = layout(HUB.replace(/ {2}core.*\n/, '').replace(/ {2}- \[core.*\n/g, ''), base.saved);
    stands(next.drawing, ['edge', 's1', 's2', 's3']);
    for (const id of ['e1', 'e3']) expect(wire(next.drawing, id).points).toEqual(wire(base.drawing, id).points);
    expect(next.report).toMatchObject({ removed: { nodes: ['core'], links: ['c1', 'c2', 'c3'] }, reroutedLinks: [] });
  });

  it('keeps the places when a link changes its direction', () => {
    const next = layout(HUB.replace('[edge, s1, {id: e1}]', '[s1, edge, {id: e1}]'), base.saved);
    stands(next.drawing, ['core', 'edge', 's1', 's2', 's3']);
    expect(wire(next.drawing, 'e1')).toMatchObject({ from: expect.stringContaining('s1'), to: expect.stringContaining('edge') });
    expect(next.report!.reroutedLinks.filter(l => l.id !== 'e1')).toEqual([]);
  });

  it('keeps the labels of old links and gives a new link its label', () => {
    const next = layout(HUB + '  - [edge, s2, {id: e2, label: one}]\n', base.saved);
    stands(next.drawing, ['core', 'edge', 's1', 's2', 's3']);
    for (const id of ['c1', 'c2', 'c3']) expect(wire(next.drawing, id).labelBox, id).toEqual(wire(base.drawing, id).labelBox);
    expect(wire(next.drawing, 'e2').labelBox).toBeDefined();
  });

  it('changes only the label when a link gets another text', () => {
    const next = layout(HUB.replace('{id: c2, label: ten}', '{id: c2, label: forty}'), base.saved);
    stands(next.drawing, ['core', 'edge', 's1', 's2', 's3']);
    expect(next.report!.reroutedLinks.filter(l => l.id !== 'c2')).toEqual([]);
  });

  it('reports level 0 for new content in the old boxes', () => {
    const next = layout(HUB.replace('{id: e1}', '{id: e1, line: dashed}').replace('[edge, s1, {id: e1, line: dashed}]', '[edge, s1, {id: e1, class: wan}]').replace('nodes:', 'classes: {wan: {line: dashed}}\nnodes:'), base.saved);
    expect(next.report).toMatchObject({ level: 0, reroutedLinks: [], movedNodes: [] });
  });

  it('keeps the places of a node with another parent and of the groups', () => {
    const next = layout(AFTER.replace('  y: {group: access,', '  y: {'), layout(AFTER).saved);
    expect(next.drawing.items.find(b => b.id === 'y')!.parent).toBeUndefined();
    for (const id of ['a', 'b', 'x', 'z']) expect(next.report!.movedNodes.map(m => m.id)).not.toContain(id);
  });

  it('keeps the ports of a group', () => {
    const yaml = `
portograph: 3
groups:
  site: {label: Site, ports: [in, out]}
nodes:
  r1: {group: site}
  r2: {group: site}
  isp: {}
links:
  - [isp, site.in, {id: up}]
  - [r1, r2, {id: core}]
  - [r1, site.in, {id: r1in}]
`;
    const old = layout(yaml), next = layout(yaml.replace('  isp: {}', '  isp: {}\n  isp2: {}') + '  - [isp2, site.out, {id: up2}]\n', old.saved);
    stands(next.drawing, ['isp', 'r1', 'r2'], old.drawing);
    expect(box(pin(next.drawing, 'site.in'))).toEqual(box(pin(old.drawing, 'site.in')));
    expect(wire(next.drawing, 'up').points).toEqual(wire(old.drawing, 'up').points);
  });

  it('obeys a relation of the new object', () => {
    const row = '\nplacement:\n  - {sameRow: [s1, s4]}\n', more = HUB.replace('  s3: {}', '  s3: {}\n  s4: {}') + '  - [core, s4, {id: c4}]\n';
    const next = layout(more + row, base.saved);
    stands(next.drawing, ['core', 'edge', 's1', 's2', 's3']);
    expect(Math.abs(centre(body(next.drawing, 's4')).y - centre(body(next.drawing, 's1')).y)).toBeLessThan(1);
  });
});

/** A group with a neighbour on each side: it cannot grow. */
const FULL = readFileSync('goldens/synthetic/a-full-group-pushes-the-frame-beside-it-for-a-new-device.yaml', 'utf8');
const FULLER = FULL.replace('  m: {group: middle}', '  m: {group: middle}\n  extra: {group: middle}') + '  - [m, extra]\n';

describe('incremental layout at level 2', () => {
  const before = layout(FULL), after = layout(FULLER, before.saved);

  it('shifts a frame as one block when a full group must grow', () => {
    const { report, drawing } = after, moved = report!.movedNodes.map(m => m.id);
    expect(report!.level).toBe(2);
    expect(moved.length).toBeGreaterThan(0);
    // The group of the new node keeps its old member.
    expect(moved).not.toContain('m');
    // A moved node keeps its place in its frame: both moved by the same vector.
    for (const { id, from, to } of report!.movedNodes) {
      const parent = body(drawing, id).parent!, [was, now] = [before.drawing, drawing].map(d => body(d, parent)) as [Drawing['items'][number], Drawing['items'][number]];
      expect([to.x - from.x, to.y - from.y], id).toEqual([now.x - was.x, now.y - was.y]);
    }
    // Nothing else moves, and a link between two standing nodes keeps its route.
    for (const b of before.drawing.items) if (b.kind === 'node' && !moved.includes(b.id)) expect(centre(body(drawing, b.id)), b.id).toEqual(centre(b));
    for (const { id, cause } of report!.reroutedLinks) expect([id, ['new', 'relaxed', 'obstructed']]).toEqual([id, expect.arrayContaining([cause])]);
    expect(report!.gain).toBeUndefined();
    expect(layout(FULLER, before.saved).saved).toBe(after.saved);
  });

  it('lets a box grow with its linked ports before a node moves', () => {
    const yaml = `
portograph: 3
nodes:
  hub: {ports: [north1, north2, west1, west2]}
  n1: {}
  n2: {}
  w1: {}
  w2: {}
  e1: {}
  s1: {}
links:
  - [hub.north1, n1]
  - [hub.north2, n2]
  - [hub.west1, w1]
  - [hub.west2, w2]
`;
    const old = layout(yaml), next = layout(yaml.replace('west2]', 'west2, a-much-longer-name, another-long-name]') + '  - [hub.a-much-longer-name, e1]\n  - [hub.another-long-name, s1]\n', old.saved);
    expect(next.report!.movedNodes).toEqual([]);
    expect(centre(body(next.drawing, 'hub'))).toEqual(centre(body(old.drawing, 'hub')));
  });

  it('changes no part of the previous drawing', () => {
    const old = before.drawing, was = structuredClone(old);
    layoutIncrement(orderForSearch(makeNetwork(parseTopology(FULLER))), old);
    expect(old).toEqual(was);
  });
});

describe('incremental layout, a clear gain', () => {
  // `y` leaves the lower group: at its first place its two links cross the others.
  const before = layout(AFTER), text = AFTER.replace('  y: {group: access,', '  y: {'), next = parseTopology(text);

  it('moves a node when at least three crossings go, two for each moved node', () => {
    const { report } = layout(text, before.saved);
    expect(report!.level).toBe(2);
    expect(report!.gain!.crossings).toBeGreaterThanOrEqual(3);
    // The edited node moves at level 1 too, so only the other nodes must pay.
    const moved = report!.movedNodes.filter(m => m.id !== 'y');
    expect(report!.gain!.crossings).toBeGreaterThanOrEqual(2 * moved.length);
  });

  it('keeps every node when the gain is below the limit', () => {
    const net = orderForSearch(makeNetwork(next)), none = { crossings: 100, perNode: 100, detourNodes: -1 };
    const { report } = layoutIncrement(net, before.drawing, undefined, none);
    expect(report.level).toBe(1);
    expect(report.gain).toBeUndefined();
    expect(report.movedNodes.map(m => m.id).filter(id => id !== 'y')).toEqual([]);
  });

  it('counts the links of the edit only', () => {
    // The old drawing keeps its crossings: a new leaf far from them gives no permission to remove them.
    const yaml = (extra: string) => `
portograph: 3
nodes: {a: {}, b: {}, x: {}, y: {}${extra ? ', leaf: {}' : ''}}
links: [[a, x], [b, y], [a, y], [b, x]${extra}]
`;
    const old = layout(yaml('')), { report } = layout(yaml(', [y, leaf]'), old.saved);
    expect(report).toMatchObject({ level: 1, movedNodes: [] });
    expect(report!.gain).toBeUndefined();
  });
});

describe('incremental layout, the warning', () => {
  it('warns with both numbers when a mesh bus dissolves, and stays silent for an ordinary edit', () => {
    const text = readFileSync('goldens/synthetic/a-mesh-over-two-rows-joins-its-bars-with-one-riser.yaml', 'utf8'), before = layout(text);
    const [doc, ids] = [before.doc, linkIds(before.doc)], next = { ...doc, links: doc.links.filter((_, i) => ids[i] !== 'a1~a2') };
    const { report } = layout(stringifyInput(next), before.saved);
    expect(report!.warning).toBe(`The edit raised the crossings from ${report!.crossings.before} to ${report!.crossings.after}. A full layout can be clearer.`);
    expect(report!.crossings.after - report!.crossings.before).toBeGreaterThanOrEqual(10);
    expect(layout(AFTER, layout(BEFORE).saved).report!.warning).toBeUndefined();
  }, 60000);
});

describe('incremental layout, ports and titles', () => {
  it('lets an idle port give its place to a port with its first link', () => {
    const text = readFileSync('goldens/synthetic/a-bundle-rows-turn-near-when-the-far-end-enters-a-frame.yaml', 'utf8'), before = layout(text);
    const { doc } = before, next = { ...doc, links: [...doc.links, { from: { node: 'core-1', port: '100G', ordinal: 4 }, to: { node: 'south-1', port: '100G', ordinal: 2 } }] };
    const { report, drawing } = layout(stringifyInput(next), before.saved);
    expect(report!.movedNodes).toEqual([]);
    expect(pin(drawing, 'core-1.100G#4').side).toBe('E');
    const yielded = report!.movedPorts.filter(p => p.cause === 'yielded');
    expect(yielded.length).toBeGreaterThan(0);
    // Only idle ports yield.
    for (const { id } of yielded) expect(pin(before.drawing, id).active, id).toBe(false);
    for (const p of before.drawing.pins) if (p.active) expect(box(pin(drawing, p.id)), p.id).toEqual(box(p));
  });

  it('keeps the title of a grown frame in the middle', () => {
    const before = layout(BEFORE), after = layout(AFTER, before.saved), middle = (d: Drawing, id: string) => { const b = body(d, id); return b.titleBox.x + b.titleBox.w / 2 - b.x - b.w / 2; };
    expect(body(after.drawing, 'access').w).toBeGreaterThan(body(before.drawing, 'access').w);
    for (const d of [before.drawing, after.drawing]) expect(Math.abs(middle(d, 'access'))).toBeLessThan(1);
  });
});

describe('incremental layout without a drawing', () => {
  // The rows of the previous drawing stand the other way round, and no small change turns a whole sheet.
  const before = layout(BEFORE), TURNED = BEFORE.replace('{above: [fabric, access]}', '{above: [access, fabric]}'), doc = parseTopology(TURNED);
  const failure = () => {
    try { autoLayout(doc, { previous: before.saved, incremental: true }); } catch (error) { return error as IncrementalLayoutError; }
    throw new Error('no failure');
  };

  it('ends with the reasons', () => {
    const error = failure();
    expect(error).toBeInstanceOf(IncrementalLayoutError);
    expect(error).toMatchObject({ name: 'IncrementalLayoutError', code: 'INCREMENTAL_FAILED' });
    expect(error.reasons.length).toBeGreaterThan(0);
    expect(error.message).not.toContain('..');
    expect(new IncrementalLayoutError(['One.', 'Two']).message).toContain('One; Two. Permit');
  });

  it('makes the ordinary layout only with allowFull, and says why', async () => {
    const ordinary = saveAutoLayout(doc, autoLayout(doc, { previous: before.saved }).recommended.drawing);
    const search = autoLayout(doc, { previous: before.saved, incremental: { allowFull: true } });
    expect(saveAutoLayout(doc, search.recommended.drawing)).toBe(ordinary);
    expect(search.incremental).toMatchObject({ level: 'full', fallback: failure().reasons });
    await expect(autoLayoutParallel(doc, { previous: before.saved, incremental: {} })).rejects.toThrow(IncrementalLayoutError);
  });

  it('needs a previous layout', () => {
    expect(() => autoLayout(doc, { incremental: true })).toThrow('An incremental layout needs the previous layout');
  });
});

describe('incremental layout, names that prove no identity', () => {
  it('names repeated ports whose count changed and does not reuse their places', () => {
    const yaml = `
portograph: 3
nodes:
  hub: {ports: [lan, lan, wan]}
  p: {}
  q: {}
  up: {}
links:
  - [{node: hub, port: lan, ordinal: 1}, p, {id: l1}]
  - [{node: hub, port: lan, ordinal: 2}, q, {id: l2}]
  - [hub.wan, up, {id: l3}]
`;
    const old = layout(yaml), next = layout(yaml.replace('[lan, lan, wan]', '[lan, lan, lan, wan]'), old.saved);
    expect(next.report!.unreliable.length).toBeGreaterThan(0);
    for (const id of ['hub', 'p', 'q', 'up']) expect(centre(body(next.drawing, id)), id).toEqual(centre(body(old.drawing, id)));
    expect(wire(next.drawing, 'l3').points).toEqual(wire(old.drawing, 'l3').points);
  });
});
