import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, restoreFinalLayout, score, serializeLayoutModel, type LayoutModel } from '../../src/index.js';
import { resolve, restoreLayoutModel, sidesOne, sizeNodes } from '../../src/internal.js';
import { EPS } from '../../src/geometry/planar.js';
import { laneOwners, sideFaces } from '../../src/layout/reservations.js';
import { portKey } from '../../src/layout/sides-one.js';
import type { RouteBatch } from '../../src/route/types.js';
import { ROUTE_RESPONSE, type CreateRouteAttempt, type RouteWorker } from '../../src/route/worker.js';
import { reversed } from '../../scripts/r3-lib.mjs';
import { createAttempt, placed } from '../layout/phase-two-fixture.js';

const sheet = readFileSync(new URL('../../goldens/synthetic/two-weighted-routed-ends-keep-clearance.yaml', import.meta.url), 'utf8');
const edge = readFileSync(new URL('../../goldens/synthetic/a-fractional-face-pitch-keeps-routed-clearance.yaml', import.meta.url), 'utf8');
const wide = sheet.replaceAll('weight: 2', 'weight: 12');

const unusableRoutes: CreateRouteAttempt = () => {
  let listen: Parameters<RouteWorker['addEventListener']>[1] | undefined;
  return {
    assets: { moduleUrl: '', wasmUrl: '' },
    worker: {
      terminate() {},
      addEventListener(type, cb) { if (type === 'message') listen = cb; },
      removeEventListener() {},
      postMessage(message) {
        const { id, batch } = message as { id: number; batch: RouteBatch };
        listen?.({ data: { kind: ROUTE_RESPONSE, id, ok: true, routes: batch.connectors.map(connector => ({
          connector: connector.id, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
        })) } });
      },
    },
  };
};

describe('stroke-aware face pitch', () => {
  it('reserves 13 px for two 3 px strokes before routing and passes G6', async () => {
    const model = await layout(parse(sheet), { createElkAttempt: createAttempt });
    expect(score(model).snapshot.gates.G6.violations).toEqual([]);

    const draft = await placed(sheet);
    for (const [id, side] of [['alder', 'bottom'], ['birch', 'top']] as const) {
      const node = draft.nodes[id]!;
      expect(node.sidePitch![side]).toBe(13);
      const [a, b] = node.ports;
      expect(Math.abs(a!.anchor!.x - b!.anchor!.x)).toBe(13);
    }
  });

  it('uses the two actual strokes and keeps a wider pill pitch', async () => {
    const mixed = sheet.replace('  alder: { group: upper }',
      '  alder: { group: upper, ports: [{ name: east, side: bottom }, { name: west, side: bottom }] }')
      .replace('[alder, birch, { id: alder-feed', '[alder.east, birch, { id: alder-feed')
      .replace('[alder, birch, { id: birch-feed, route: orthogonal, weight: 2 }]',
        '[alder.west, birch, { id: birch-feed, route: orthogonal, weight: 1 }]');
    const draft = await placed(mixed);
    expect(draft.nodes.alder!.sidePitch!.bottom).toBe(15);
    expect(draft.nodes.birch!.sidePitch!.top).toBe(12.25);
  });

  it('does not count an overlay end as a second routed port', async () => {
    const overlay = sheet.replace('id: birch-feed, route: orthogonal', 'id: birch-feed, route: overlay');
    const draft = await placed(overlay);
    expect(draft.nodes.alder!.sidePitch!.bottom).toBe(12);
    expect(draft.nodes.birch!.sidePitch!.top).toBe(12);
  });

  it('counts a shared port once and reserves body width on a face with two distinct ends', async () => {
    const shared = sheet.replace('  alder: { group: upper }',
      '  alder: { group: upper, ports: [{ name: main, side: bottom }] }')
      .replaceAll('[alder, birch,', '[alder.main, birch,')
      .replaceAll('weight: 2', 'weight: 12');
    const draft = await placed(shared);
    expect(draft.nodes.alder!.sidePitch!.bottom).toBe(15);
    expect(draft.nodes.birch!.sidePitch!.top).toBe(28);
    expect(draft.nodes.birch!.bounds!.width).toBeGreaterThanOrEqual(76);
  });

  it('refuses a restored face pitch smaller than the stroke floor', async () => {
    const model = await layout(parse(sheet), { createElkAttempt: createAttempt });
    const saved = serializeLayoutModel(model);
    expect(restoreFinalLayout(saved).nodes.alder!.sidePitch!.bottom).toBe(13);

    const json = JSON.parse(saved) as LayoutModel;
    json.nodes.alder!.sidePitch!.bottom = 12;
    expect(() => restoreFinalLayout(JSON.stringify(json))).toThrow('Invalid measured pitch on alder.bottom');
  });

  it.each([undefined, 'links', 'nodes'] as const)('passes G6 at the former 12 px tolerance edge (reversed %s)', async order => {
    const model = await layout(parse(order === undefined ? edge : reversed(edge, order)), { createElkAttempt: createAttempt });
    expect(score(model).snapshot.gates.G6.violations).toEqual([]);
    expect(model.nodes.alder!.sidePitch!.bottom).toBeGreaterThan(12);
  });

  it('refuses anchors that miss G6 even if the stored pitch still holds', async () => {
    const model = await layout(parse(sheet), { createElkAttempt: createAttempt });
    const json = JSON.parse(serializeLayoutModel(model)) as LayoutModel;
    for (const nodes of [json.nodes, json.freeze!.placement!.nodes]) {
      for (const node of Object.values(nodes)) node.ports.find(port => port.engineOrder === 1)!.anchor!.x -= 5 * EPS;
    }
    const run = json.links[0]!.path!.segments[0]!;
    run.from.x -= 5 * EPS;
    run.to.x -= 5 * EPS;
    expect(() => restoreFinalLayout(JSON.stringify(json))).toThrow('Insufficient routed face clearance on alder.bottom');
  });

  it('checks the actual terminal runs after both drift within their endpoint tolerance', async () => {
    const model = await layout(parse(sheet), { createElkAttempt: createAttempt });
    const saved = serializeLayoutModel(model);
    const shifted = (move: number): LayoutModel => {
      const json = JSON.parse(saved) as LayoutModel;
      for (const [index, link] of json.links.entries()) {
        const run = link.path!.segments[0]!, dx = index === 0 ? -move : move;
        run.from.x += dx;
        run.to.x += dx;
      }
      return json;
    };
    const control = restoreFinalLayout(JSON.stringify(shifted(EPS / 2)));
    expect(score(control).snapshot.gates.G6.passed).toBe(true);

    const drift = shifted(3 * EPS / 4);
    const gates = score(drift).snapshot.gates;
    expect(gates.G7.passed).toBe(true);
    expect(gates.G6.violations).toMatchObject([{ code: 'parallel-clearance', elements: ['link-1', 'link-2'] }]);
    expect(() => restoreFinalLayout(JSON.stringify(drift))).toThrow(/routed terminal clearance on alder\.bottom.*link-1.*link-2/i);
  });

  it('refuses a weakened pitch even after one of its links was removed', async () => {
    const shared = wide.replace('  alder: { group: upper }', '  alder: { group: upper, ports: { side: bottom, list: [p,q] } }')
      .replaceAll('[alder, birch,', '[alder.p, birch,');
    const model = await layout(parse(shared), { createElkAttempt: createAttempt, createRouteAttempt: unusableRoutes });
    const saved = serializeLayoutModel(model);
    expect(model.removedLinks).toEqual(['link-2']);
    expect(restoreFinalLayout(saved).nodes.birch!.sidePitch!.top).toBe(28);

    const json = JSON.parse(saved) as LayoutModel;
    json.nodes.birch!.sidePitch!.top = json.freeze!.placement!.nodes.birch!.sidePitch!.top = 12;
    expect(() => restoreFinalLayout(JSON.stringify(json))).toThrow('Invalid measured pitch on birch.top');
  });

  it('reserves the pitch and body width of known sides before the skeleton', () => {
    const model = sizeNodes(sidesOne(resolve(parse(wide))));
    for (const [id, side] of [['alder', 'bottom'], ['birch', 'top']] as const) {
      expect(model.nodes[id]!.sidePitch![side]).toBe(28);
      expect(model.nodes[id]!.size!.width).toBe(76);
    }
  });

  it('refuses a weakened size-stage pitch before the skeleton can read it', () => {
    const model = sizeNodes(sidesOne(resolve(parse(wide))));
    const saved = serializeLayoutModel(model);
    expect(restoreLayoutModel(saved).nodes.alder!.sidePitch!.bottom).toBe(28);

    const json = JSON.parse(saved) as LayoutModel;
    json.nodes.alder!.sidePitch!.bottom = 12;
    expect(() => restoreLayoutModel(JSON.stringify(json))).toThrow('Invalid measured pitch on alder.bottom');
  });

  it('refuses a known side demoted to a provisional sizing side in an early save', () => {
    const model = sizeNodes(sidesOne(resolve(parse(wide))));
    const json = JSON.parse(serializeLayoutModel(model)) as LayoutModel;
    const node = json.nodes.alder!, port = node.ports[0]!;
    port.sizingSide = 'bottom';
    delete port.side;
    node.sidePitch!.bottom = 12;
    node.size!.width = 50;
    node.ports.reverse();
    expect(() => restoreLayoutModel(JSON.stringify(json))).toThrow(/side decision differs.*alder/i);
  });

  it('refuses an altered provisional sizing side by port identity', () => {
    const lateral = wide.replace('  lower: { tier: 1 }\n', '').replace('group: lower', 'group: upper');
    const model = sizeNodes(sidesOne(resolve(parse(lateral))));
    const json = JSON.parse(serializeLayoutModel(model)) as LayoutModel;
    const port = json.nodes.alder!.ports[0]!;
    json.nodes.alder!.ports.reverse();
    expect(restoreLayoutModel(JSON.stringify(json)).nodes.alder!.ports).toEqual(model.nodes.alder!.ports);
    expect(port.side).toBeUndefined();
    expect(port.sizingSide).toBe('right');
    port.sizingSide = 'left';
    expect(() => restoreLayoutModel(JSON.stringify(json))).toThrow(/side decision differs.*alder/i);
  });

  it('matches an early side hint to its reservation instead of the saved port flags', () => {
    const one = sheet.replaceAll('route: orthogonal, ', '').split('  - [alder, birch, { id: birch-feed')[0]!;
    const resolved = resolve(parse(one));
    const ref = resolved.nodes.alder!.ports[0]!.ref;
    const hints = new Map([[portKey(ref), 'right' as const]]);
    const laneKeys = new Set(hints.keys());
    const promised = new Map([[portKey(ref), { link: resolved.links[0]!.id, bends: 1, shape: 'lane' as const }]]);
    resolved.reservations = [...sideFaces(hints, promised, 'initial', 0), ...laneOwners(laneKeys, hints, promised, 'initial', 0)];
    const model = sizeNodes(sidesOne(resolved, hints, laneKeys));
    const saved = serializeLayoutModel(model);
    expect(restoreLayoutModel(saved).nodes.alder!.ports[0]).toMatchObject({ side: 'right', sideHint: true, laneHint: true, naturalSide: 'bottom' });

    const json = JSON.parse(saved) as LayoutModel;
    const forged = json.nodes.alder!.ports[0]!;
    forged.side = 'bottom';
    delete forged.naturalSide;
    delete forged.sideHint;
    delete forged.laneHint;
    expect(() => restoreLayoutModel(JSON.stringify(json))).toThrow(/side decision differs.*alder/i);
  });

  it('leaves estimated sides at base pitch until stage 5 settles them', async () => {
    const lateral = wide.replace('  lower: { tier: 1 }\n', '').replace('group: lower', 'group: upper');
    const sized = sizeNodes(sidesOne(resolve(parse(lateral))));
    expect(sized.nodes.alder!.ports.every(port => port.side === undefined)).toBe(true);
    expect(sized.nodes.alder!.sidePitch!.right).toBe(12);

    const draft = await placed(lateral);
    const side = draft.nodes.alder!.ports[0]!.side!;
    expect(draft.nodes.alder!.sidePitch![side]).toBe(28);
  });

  it.each([
    ['pitch', wide.replaceAll('weight: 12', 'weight: 1e308')],
    ['capacity', wide.replaceAll('weight: 12', 'weight: 5e307')
      + '  - [alder, birch, { id: cedar-feed, route: orthogonal, weight: 5e307 }]\n'],
  ])('refuses a non-finite %s at the face that cannot fit', async (_name, text) => {
    await expect(layout(parse(text), { createElkAttempt: createAttempt }))
      .rejects.toThrow('Routed stroke pitch exceeds finite capacity on alder.bottom');
  });
});
