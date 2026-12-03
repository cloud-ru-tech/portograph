import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { layout, parse } from '../../src/index.js';
import type { LayoutModel } from '../../src/index.js';
import { resolve, restoreLayoutModel, serializeLayoutModel, sidesOne, sizeNodes, skeleton } from '../../src/internal.js';
import { hintRefusal } from '../../src/layout/side-hints.js';
import { findPort } from '../../src/layout/row-paths.js';
import { portId } from '../../src/layout/skeleton-graph.js';
import { planRoute } from '../../src/route/index.js';
import { areaOverlap } from '../../src/geometry/oriented.js';
import { labelArea, paintedWires } from '../../src/score/model.js';
import { overlayCrossingPairs } from '../../src/layout/read/crossings.js';
import { measureOverlayCourses, refused } from '../../src/layout/course-measure.js';
import { overlayChordAdmitted } from '../../src/layout/frame-paths.js';
import { createAttempt, placed } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import * as seat from '../../src/layout/overlay-seat.js';
import * as nest from '../../src/layout/overlay-nest.js';
import { pathBends } from '../../src/layout/objective.js';
import { comparable, reversed } from '../../scripts/r3-lib.mjs';

const fixture = (name: string): string => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const twins = (name: string): string[] => [fixture(name), fixture(name + '-reversed')];
const oneLine = (yaml: string): string => yaml.replace(/"?lines"?: [23]/, match => match.slice(0, -1) + '1');
const lay = (yaml: string, extra: Parameters<typeof layout>[1] = {}) =>
  layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt, ...extra });

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, next]) => [key, sortedKeys(next)]));
}

function slots(model: LayoutModel, group: string) {
  return model.groups[group]!.nodes.map(id => model.nodes[id]!).flatMap(node => node.ports.map(port => ({
    id: portId(port.ref), side: port.side, order: port.engineOrder,
    offset: port.side === 'top' || port.side === 'bottom' ? port.anchor!.x - node.bounds!.x : port.anchor!.y - node.bounds!.y,
  }))).sort((a, b) => a.id.localeCompare(b.id));
}

it('a wrapped row with overlay links only keeps the stage-5 face slots and takes no router batch', async () => {
  for (const yaml of twins('a-wrapped-row-with-overlay-links-only')) {
    const model = await placed(yaml);
    const single = await placed(oneLine(yaml));
    const offsets = [0, 0, 0, 131.5, 131.5, 131.5, 263, 263, 263, 394.5, 394.5, 394.5];
    expect(model.rowWraps).toEqual([expect.objectContaining({ group: 'row', lines: 3, offsets, held: [], stems: [] })]);
    const placedNodes = model.rowWraps![0]!.units.flat().map(id => model.nodes[id]!.bounds!);
    expect(Math.max(...placedNodes.map(box => box.x + box.width)) - Math.min(...placedNodes.map(box => box.x))).toBe(504.5);
    expect(slots(model, 'row')).toEqual(slots(single, 'row'));
    const seated = vi.spyOn(seat, 'seatOverlayEnds'), traded = vi.spyOn(nest, 'nestOverlayPorts');
    try {
      const draw = await lay(yaml), one = await lay(oneLine(yaml));
      const shape = ({ units, slotOrder, ...geometry }: NonNullable<LayoutModel['rowWraps']>[number]) => {
        void units; void slotOrder;
        return geometry;
      };
      // Ticket 54 can change the assignment, but not the slots or the stage-4 order.
      expect(draw.rowWraps?.map(shape)).toEqual(model.rowWraps?.map(shape));
      expect(draw.groups.row!.rowOrder).toEqual(model.groups.row!.rowOrder);
      expect(slots(draw, 'row')).toEqual(slots(one, 'row'));
      expect(slots(draw, 'row')).toEqual(slots(model, 'row'));
      expect(seated.mock.results.flatMap(item => item.type === 'return' ? item.value : [])).toEqual([]);
      expect(traded.mock.results.flatMap(item => item.type === 'return' ? item.value : [])).toEqual([]);
      expect(planRoute(draw).batches).toEqual([]);
      expect(Object.values(draw.nodes).flatMap(node => node.ports).some(port => port.sideHint || port.courseHint)).toBe(false);
    } finally { seated.mockRestore(); traded.mockRestore(); }
  }
});

it('a labelled overlay link from each line keeps its wrap and all three labels', async () => {
  for (const yaml of twins('a-label-on-each-line-of-an-overlay-wrap')) {
    const model = await lay(yaml);
    expect(model.rowWraps?.[0]?.lines).toBe(3);
    const flat = await lay(oneLine(yaml));
    expect(model.links.map(pathBends)).toEqual(flat.links.map(pathBends));
    const crossings = (draw: LayoutModel) => overlayCrossingPairs(paintedWires(draw).map(wire => wire.segments));
    expect(crossings(model)).toBe(crossings(flat));
    expect(model.courses).toBeUndefined();
    expect(Object.values(model.nodes).flatMap(node => node.ports).some(port => port.sideHint || port.courseHint)).toBe(false);
    expect(model.diagnostics.filter(note => note.code === 'LINK_LABEL_SHORTENED' || note.code === 'LINK_LABEL_ON_BORDER')).toEqual([]);
    const labels = model.labels.filter(label => label.role === 'link');
    expect(labels.map(label => label.text).sort()).toEqual(['Aster', 'Birch', 'Cedar']);
    for (const label of labels) {
      expect(label.omitted).not.toBe(true);
      expect(label.bounds).toBeDefined();
      const area = labelArea(label);
      expect(Object.values(model.nodes).some(node => areaOverlap(area, node.bounds!))).toBe(false);
      expect(model.labels.some(other => other !== label && other.bounds !== undefined && areaOverlap(area, labelArea(other)))).toBe(false);
    }
  }
});

function meshNotes(model: LayoutModel) {
  return model.diagnostics.filter(note => note.code === 'MESH_BUS_DECLINED');
}

it.each([
  ['a-mesh-bus-on-a-wrapped-row-is-declined', []],
  ['a-clique-across-a-wrapped-and-an-unwrapped-group', []],
  ['a-disjoint-mesh-of-the-tier-keeps-its-bus', ['d', 'e', 'f']],
  ['a-mesh-of-two-rows-keeps-the-bus-of-the-unwrapped-row', ['d', 'e', 'f']],
  ['a-named-bus-port-with-a-link-to-an-excluded-clique', []],
] as const)('%s keeps the clique decision under declaration reversal', async (name, bus) => {
  for (const yaml of twins(name)) {
    const model = resolve(parse(yaml));
    expect(model.wrapRequests?.[0]?.state).toBe('wrap');
    expect((model.meshBuses ?? []).flatMap(item => item.nodes).sort()).toEqual(bus);
    const declined = meshNotes(model).filter(note => note.message.includes('wrapped-row'));
    expect(declined).toHaveLength(1);
    expect(declined[0]!.owners).toHaveLength(3);
    if (name.startsWith('a-named-bus')) expect(meshNotes(model).some(note => note.message.includes('shared-port'))).toBe(true);
    // A route override leaves the links plain and bypasses mesh inference, without changing the allocated ports.
    const plain = resolve(parse(yaml.replaceAll('class: sync', 'class: sync, route: overlay')));
    for (const node of Object.keys(model.nodes).filter(id => !(bus as readonly string[]).includes(id))) {
      expect(model.nodes[node]!.ports).toEqual(plain.nodes[node]!.ports);
    }
    for (const link of model.links.filter(item => item.meshBus === undefined)) {
      expect(link.attachments).toEqual(plain.links.find(item => item.id === link.id)!.attachments);
    }
    const draw = await lay(yaml);
    expect(draw.rowWraps?.[0]?.lines).toBe(2);
  }
});

it('an overlay link with the option off keeps the row on one line and names the option and owners', async () => {
  for (const yaml of twins('a-wrap-with-overlay-over-bodies-off')) {
    const draw = await lay(yaml);
    expect(draw.rowWraps).toBeUndefined();
    expect(draw.wrapRequests).toEqual([expect.objectContaining({ state: 'declined', reason: 'overlay-option-off',
      owners: [{ kind: 'link', id: 'a->b' }] })]);
    expect(draw.diagnostics).toContainEqual(expect.objectContaining({ code: 'ROW_WRAP_DECLINED', message: expect.stringContaining('layout.overlayOverBodies is off') }));
  }
});

it('a declined wrap and a refused wrap keep their mesh bus', async () => {
  for (const yaml of twins('a-declined-wrap-keeps-its-mesh-bus')) {
    const declined = await lay(yaml);
    expect(declined.rowWraps).toBeUndefined();
    expect(declined.meshBuses).toHaveLength(1);
    expect(declined.wrapRequests?.[0]).toMatchObject({ state: 'declined', reason: 'overlay-option-off' });
    const refused = await lay(yaml.replace('overlayOverBodies: false', 'overlayOverBodies: true'), { testWrapRefusals: [{ group: 'row', at: 1 }] });
    expect(refused.rowWraps).toBeUndefined();
    expect(refused.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'test' });
    expect(refused.meshBuses).toHaveLength(1);
  }
});

it('early restore rejects the attachments and bus of a one-line mesh under a selected wrap', async () => {
  for (const yaml of twins('a-mesh-bus-on-a-wrapped-row-is-declined')) {
    const model = resolve(parse(yaml)), donor = resolve(parse(oneLine(yaml)));
    expect(model.wrapRequests?.[0]?.state).toBe('wrap');
    const saved = (value: LayoutModel) => JSON.stringify(sortedKeys(JSON.parse(serializeLayoutModel(value))));
    expect(restoreLayoutModel(saved(model)).wrapRequests).toEqual(model.wrapRequests);
    expect(() => restoreLayoutModel(saved({ ...model, links: donor.links, nodes: donor.nodes, meshBuses: donor.meshBuses! })))
      .toThrow(/Resolved semantics differ from document.*link/);
    const draw = await lay(yaml);
    expect(restoreLayoutModel(saved(draw)).rowWraps).toEqual(draw.rowWraps);
  }
});

it('a wide title does not reorder an overlay row after stage 5', async () => {
  const name = 'a-wide-title-does-not-reorder-an-overlay-row';
  const base = fixture(name), unkey = (yaml: string) => yaml.replace(', lines: 3', '');
  for (const [index, yaml] of twins(name).entries()) {
    // Section 9 keeps the inherited stage-4 order. The unkeyed stage-4 control has the same node reversal.
    const unkeyed = sizeNodes(sidesOne(resolve(parse(unkey(yaml)))));
    await skeleton(unkeyed, { createAttempt });
    const inherited = index === 0 ? ['a', 'b', 'c'] : ['c', 'b', 'a'];
    expect(unkeyed.groups.row!.rowOrder).toEqual(inherited);
    const stageFive = await placed(yaml), draw = await lay(yaml);
    expect(stageFive.groups.row!.rowOrder).toEqual(inherited);
    expect(draw.rowWraps?.[0]?.lines).toBe(3);
    expect(draw.groups.row!.rowOrder).toEqual(inherited);
    expect(draw.groups.row!.bounds!.width).toBeGreaterThan(3 * 110 + 2 * 21.5 + 2 * 15);
    expect((await lay(oneLine(yaml))).groups.row!.rowOrder).toEqual([...inherited].reverse());
  }
  expect(comparable({ serializeLayoutModel }, await lay(reversed(base, 'links')))).toEqual(comparable({ serializeLayoutModel }, await lay(base)));
});

it('an authored lateral side on an overlay end is kept', async () => {
  for (const yaml of twins('an-authored-lateral-side-on-an-overlay-end-is-kept')) {
    const draw = await lay(yaml), link = draw.links[0]!;
    expect(draw.rowWraps?.[0]?.lines).toBe(2);
    expect(findPort(draw, link.attachments!.from)?.side).toBe('left');
    expect(draw.courses).toBeUndefined();
  }
});

it('an overlay chord that is bent is counted once', async () => {
  for (const yaml of twins('an-overlay-chord-that-is-bent-is-counted')) {
    const model = await lay(yaml);
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    const link = model.links[0]!;
    expect(link.path!.segments.length).toBeGreaterThan(1);
    expect(model.diagnostics.filter(note => note.code === 'ROW_WRAP_CHORD_BENT')).toEqual([
      expect.objectContaining({ severity: 'info', owners: [link.owner], message: expect.stringContaining(link.id) }),
    ]);
  }
});

it('the overlay eligible filter refuses a real offer for an end of a placed wrap', async () => {
  const name = 'an-overlay-link-of-a-wrapped-row-takes-no-course';
  for (const [index, yaml] of twins(name).entries()) {
    // The room in x (ticket 45) straightens link-6 since the name counter reads hidden crossings as none (field ticket 28): the course
    // filter is read on the sheet without the room, where the written order gives the bent baseline.
    const base = await lay(yaml, { testOverlayCourses: false, testRoomOff: true });
    expect(base.rowWraps?.[0]?.lines).toBe(2);
    expect(measureOverlayCourses(base, base).courses).toEqual([]);
    const unwrapped = { ...base };
    delete unwrapped.rowWraps;
    const offers = measureOverlayCourses(unwrapped, base).courses;
    // The written order gives the bent baseline that the real offer needs.
    if (index === 0) {
      expect(offers.map(item => item.link)).toEqual(['link-6']);
      const link = base.links.find(item => item.id === offers[0]!.link)!;
      expect(overlayChordAdmitted(base, link)).toBe(false);
      expect(pathBends(link)).toBeGreaterThan(0);
    }
    const draw = await lay(yaml);
    expect(draw.rowWraps?.[0]?.lines).toBe(2);
    expect(draw.courses).toBeUndefined();
    for (const link of draw.links) for (const ref of [link.attachments!.from, link.attachments!.to]) {
      expect(findPort(draw, ref)?.sideHint).toBeUndefined();
    }
  }
});

it('neither port of an overlay link to a selected wrap takes a side hint', async () => {
  for (const yaml of twins('a-wrapped-row-with-overlay-links-only')) {
    const model = await lay(yaml);
    expect(model.rowWraps?.[0]?.lines).toBe(3);
    const link = model.links[0]!;
    for (const ref of [link.attachments!.from, link.attachments!.to]) expect(hintRefusal(model, ref)).toMatch(/wrap/);
    const one = await lay(oneLine(yaml));
    const control = one.links.find(item => item.id === link.id)!;
    for (const ref of [control.attachments!.from, control.attachments!.to]) expect(hintRefusal(one, ref)).toBeUndefined();
  }
});

it('the routed refused predicate excludes a constructed routed fact at a placed wrap', async () => {
  for (const yaml of twins('an-overlay-link-of-a-wrapped-row-takes-no-course')) {
    const model = await placed(yaml);
    const overlay = model.links.find(link => link.layer === 'overlay')!;
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    // Ticket 24 cannot place a wrap with a routed end. This is a predicate test, not a routed sheet.
    const link = { ...overlay, layer: 'routed' as const };
    expect(refused(model, link)).toBe(true);
    const unwrapped = { ...model };
    delete unwrapped.rowWraps;
    expect(refused(unwrapped, link)).toBe(false);
  }
});

it('an overlay end seat on a wrapped row moves a free port without moving any member', async () => {
  const name = 'an-overlay-end-seat-on-a-wrapped-row';
  for (const [index, yaml] of twins(name).entries()) {
    const model = await placed(yaml);
    const read = vi.spyOn(seat, 'seatOverlayEnds');
    try {
      const draw = await lay(yaml);
      expect(draw.rowWraps).toEqual(model.rowWraps);
      expect(draw.rowWraps?.[0]?.lines).toBe(2);
      if (index === 0) {
        expect(read.mock.results.flatMap(item => item.type === 'return' ? item.value : [])).toContain('port:["row3",true,null,1]');
        expect(draw.links.filter(link => (pathBends(link) ?? 0) > 0).length).toBeGreaterThanOrEqual(2);
        expect(slots(draw, 'row').find(port => port.id.startsWith('port:["row3"'))?.offset)
          .not.toBe(slots(model, 'row').find(port => port.id.startsWith('port:["row3"'))?.offset);
      }
    } finally { read.mockRestore(); }
  }
});

it('a port trade keeps a wrapped row valid and exchanges only free slots', async () => {
  const name = 'a-port-trade-keeps-a-wrapped-row-valid';
  for (const [index, yaml] of twins(name).entries()) {
    const model = await placed(yaml);
    const read = vi.spyOn(nest, 'nestOverlayPorts');
    try {
      const draw = await lay(yaml);
      expect(draw.rowWraps).toEqual(model.rowWraps);
      expect(draw.rowWraps?.[0]?.lines).toBe(2);
      if (index === 0) {
        const ids = ['port:["row1",true,null,2]', 'port:["row1",true,null,3]'];
        expect(read.mock.results.flatMap(item => item.type === 'return' ? item.value : [])).toEqual(ids);
        const old = slots(model, 'row').filter(port => ids.includes(port.id));
        const next = slots(draw, 'row').filter(port => ids.includes(port.id));
        expect(next.map(port => port.order)).toEqual(old.map(port => port.order).reverse());
        expect(next.map(port => port.offset)).toEqual(old.map(port => port.offset).reverse());
      }
    } finally { read.mockRestore(); }
  }
});

it.each([
  'a-wrapped-row-with-overlay-links-only', 'an-overlay-end-seat-on-a-wrapped-row',
  'a-port-trade-keeps-a-wrapped-row-valid', 'a-label-on-each-line-of-an-overlay-wrap',
  'a-mesh-bus-on-a-wrapped-row-is-declined', 'a-clique-across-a-wrapped-and-an-unwrapped-group',
  'a-disjoint-mesh-of-the-tier-keeps-its-bus', 'a-named-bus-port-with-a-link-to-an-excluded-clique',
  'a-mesh-of-two-rows-keeps-the-bus-of-the-unwrapped-row', 'a-declined-wrap-keeps-its-mesh-bus',
  'an-overlay-link-of-a-wrapped-row-takes-no-course',
])('%s keeps the full result when only the links reverse', async name => {
  const yaml = fixture(name), api = { serializeLayoutModel };
  expect(comparable(api, await lay(reversed(yaml, 'links')))).toEqual(comparable(api, await lay(yaml)));
});
