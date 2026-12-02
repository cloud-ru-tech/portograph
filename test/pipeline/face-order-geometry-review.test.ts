import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, type LayoutModel } from '../../src/index.js';
import { layoutBeforeFaceOrderForTest } from '../../src/pipeline/index.js';
import { straightFaceMatches } from '../../src/layout/read/face-crossings.js';
import { readFaceOrderTrial, judgeFaceOrder } from '../../src/layout/settled-face-judge.js';
import { proposeFaceOrders, readFaceOrderGeometry } from '../../src/layout/settled-face-order.js';
import { createColdAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { scene } from '../render/fixture.js';

const options = { createElkAttempt: createColdAttempt, createRouteAttempt: createAvoidAttempt };
const golden = (name: string) => parse(readFileSync(new URL('../../goldens/' + name + '.yaml', import.meta.url), 'utf8'));

// The controlled trial from the review. The overlay moves from the merge trunk
// to one member and the adjacent authored stem. Juniper separately loses a crossing.
function besideJuniper(model: LayoutModel, y: number): LayoutModel {
  const full = structuredClone(model);
  const own = { kind: 'bundle' as const, id: 'merged' };
  const shared = { kind: 'shared-stem' as const, id: 'junction:review' };
  const pt = (x: number, y: number) => ({ x: x + 730, y: y + 30 });
  const box = (x: number, y: number, width: number, height: number) => ({ ...pt(x, y), width, height });
  const port = (node: string, name: string, side: 'top' | 'right' | 'bottom' | 'left', x: number, y: number) =>
    ({ node, name, side, anchor: pt(x, y), pill: false });
  const section = scene({
    nodes: [
      { id: 'a', bounds: box(0, 0, 120, 40) }, { id: 'b', bounds: box(0, 200, 120, 40) },
      { id: 'hub', bounds: box(-108, 10, 40, 30) }, { id: 'dst1', bounds: box(-135, 115, 23, 10) }, { id: 'dst2', bounds: box(-65, 115, 23, 10) },
      { id: 'l', bounds: box(-170, y - 8, 20, 16) }, { id: 'r', bounds: box(68, y - 8, 16, 16) },
    ],
    ports: [
      port('a', 'p', 'bottom', 20, 40), port('a', 'q', 'bottom', 100, 40),
      port('b', 'p', 'top', 20, 200), port('b', 'q', 'top', 100, 200),
      port('hub', 'out', 'bottom', -88, 40), port('dst1', 'in', 'top', -125, 115), port('dst2', 'in', 'top', -55, 115),
      port('l', 'out', 'right', -150, y), port('r', 'in', 'left', 68, y),
    ],
    links: [
      ...([[20, 'merge-one'], [100, 'merge-two']] as const).map(([x, id]) => ({
        id, from: 'a', to: 'b', bundle: 'merged', technique: 'merge' as const,
        points: [pt(x, 40), pt(x, 103), pt(60, 103), pt(60, 160), pt(x, 160), pt(x, 200)],
      })),
      { id: 'j1', from: 'hub', to: 'dst1', points: [pt(-88, 40), pt(-88, 103), pt(-125, 115)] },
      { id: 'j2', from: 'hub', to: 'dst2', points: [pt(-88, 40), pt(-88, 103), pt(-55, 115)] },
      { id: 'over', from: 'l', to: 'r', layer: 'overlay', points: [pt(-150, y), pt(68, y)] },
    ],
    bundles: [{
      id: 'merged', owner: own, layer: 'routed', nodes: ['a', 'b'], members: ['merge-one', 'merge-two'],
      mergeRuns: [{ id: 'trunk', members: ['merge-one', 'merge-two'], count: 2,
        path: { owner: own, layer: 'routed', fixed: true, segments: [{ from: pt(60, 103), to: pt(60, 160), owner: own }] } }],
    }],
  });
  const branches = section.links.filter(link => link.id === 'j1' || link.id === 'j2');
  const point = pt(-88, 103);
  for (const branch of branches) {
    branch.junctionEnd = 'from';
    branch.path!.segments[0]!.owner = shared;
    branch.path!.segments[1]!.straight = true;
  }
  section.junctions.push({ id: shared.id, owner: shared, port: branches[0]!.attachments!.from, links: branches.map(l => l.id),
    layer: 'routed', stem: { from: pt(-88, 40), to: point, owner: shared }, point, authored: true, strokeWidth: 1.5 });
  for (const node of Object.values(section.nodes)) node.ports.forEach((port, i) => { port.engineOrder = i; });
  Object.assign(full.nodes, section.nodes);
  Object.assign(full.groups, section.groups);
  Object.assign(full.document.nodes, section.document.nodes);
  Object.assign(full.document.groups, section.document.groups);
  const offset = full.links.length;
  full.document.links.push(...section.document.links);
  full.links.push(...section.links.map(link => ({ ...link, sourceIndex: link.sourceIndex + offset })));
  full.bundles.push(...section.bundles);
  full.junctions.push(...section.junctions);
  full.canvas!.width = 930;
  return full;
}

it('refuses the reviewed trial that trades a drawn merge-trunk crossing for two crossings', async () => {
  const doc = golden('synthetic/a-settled-overlay-face-exchanges-two-slots');
  const base = besideJuniper(await layoutBeforeFaceOrderForTest(doc, options), 142);
  const trial = besideJuniper(await layout(doc, options), 73);
  const before = readFaceOrderTrial(base), after = readFaceOrderTrial(trial);
  const { offers } = proposeFaceOrders(base, straightFaceMatches(base));
  expect(offers.map(({ node, side }) => [node, side])).toEqual([['juniper', 'top']]);
  expect(judgeFaceOrder(base, trial, before, after, offers, undefined).reasons)
    .toContain('visible mixed strict crossing pairs increases from 2 to 3');
  expect([before.visible.points.mixed, after.visible.points.mixed]).toEqual([2, 3]);
});

it('takes the ISP3 exchange with a small LAN width increase and no new crossing at RS', async () => {
  const doc = golden('bgplab/session-5-routeserver');
  const base = await layoutBeforeFaceOrderForTest(doc, options), result = await layout(doc, options);
  expect(straightFaceMatches(base).filter(pair => pair.node === 'isp3')).toHaveLength(1);
  expect(straightFaceMatches(result).filter(pair => pair.node === 'isp3')).toHaveLength(0);
  expect(base.nodes['lan-1']!.bounds!.width).toBeCloseTo(263.3902, 3);
  expect(result.nodes['lan-1']!.bounds!.width).toBeCloseTo(265.6280, 3);
  const atRS = (model: LayoutModel) => [...readFaceOrderTrial(model).crossings].filter(([, hit]) =>
    hit.visible && hit.faces.some(face => face.startsWith('rs|'))).map(([id, hit]) => [id, hit.points]);
  expect(atRS(base)).toEqual(expect.arrayContaining(atRS(result)));
  expect(result.diagnostics).toContainEqual(expect.objectContaining({
    code: 'FACE_ORDER_TAKEN',
    message: expect.stringMatching(/lan-1.*12 px/),
    owners: expect.arrayContaining([{ kind: 'node', id: 'lan-1' }]),
  }));
});

it.each([
  [-1, /shrinks n width/],
  [13, /past one port pitch \(12 px\)/],
  [1, /without a port that needs the extra room/],
])('refuses remote width change %s with no placed port demand', (step, reason) => {
  const base = scene({ nodes: [{ id: 'n', bounds: { x: 0, y: 0, width: 48, height: 48 } }] });
  const trial = structuredClone(base);
  trial.nodes.n!.bounds!.width += step;
  expect(readFaceOrderGeometry(base, trial).faults).toContainEqual(expect.objectContaining({ reason: expect.stringMatching(reason) }));
});
