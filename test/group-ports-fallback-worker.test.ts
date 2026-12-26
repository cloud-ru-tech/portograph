// @isolated-test
import { expect, it, vi } from 'vitest';
import { checkLayoutText, checkPicture, computeGeometry, parseInput, routeLayout } from '../src/index.js';
import type { RoutePoint } from '../src/index.js';

type SentBatch = { shapes: { id: string; x: number; y: number; w: number; h: number }[] };
const worker = vi.hoisted(() => ({
  answers: [] as { id: string; points: RoutePoint[] }[][], posted: [] as SentBatch[][],
}));
vi.mock('node:worker_threads', async importOriginal => {
  const actual = await importOriginal<typeof import('node:worker_threads')>();
  const { EventEmitter } = await import('node:events');
  return {
    ...actual,
    Worker: class extends EventEmitter {
      postMessage(batches: SentBatch[]) {
        worker.posted.push(batches);
        const routes = worker.answers.shift() ?? [];
        queueMicrotask(() => this.emit('message', { ok: true, routes }));
      }
      async terminate() { return 0; }
    },
  };
});

function resolved(input: string, text: string) {
  const doc = parseInput(input);
  const check = checkLayoutText(doc, text);
  expect(check.errors).toEqual([]);
  return { doc, layout: check.resolved! };
}

it('orders obstacles, protects the active name and rejects a shortcut through a node', async () => {
  const { doc, layout } = resolved('portograph: 3\ngroups: {core: {ports: [send]}, yard: {}, pier: {}}\nnodes: {z: {group: yard}, a: {group: yard}}\nlinks: [[core.send, a, {id: wire}]]',
    'layout: 1\ngroups: {core: 1 1, pier: 2 1}\nnodes: {z: 1 2, a: 1 3}\nports: {core: E send}\nlinks: {wire: auto}');
  const geo = computeGeometry(doc, layout), [port] = geo.ports!, frame = geo.groups.find(g => g.id === 'core')!;
  const pill = frame.portPills![port!.id]!, [x, y] = port!.at, target = geo.nodes.find(n => n.id === 'a')!.box;
  worker.posted = [];
  worker.answers = [[{ id: 'wire', points: [[x + pill.width / 2, y], [target.x, y]] }]];
  const result = await routeLayout(doc, layout);
  const shapes = worker.posted[0]![0]!.shapes;
  const ids = shapes.map(s => s.id).filter(id => !id.startsWith('wall:') && !id.startsWith('title:'));
  expect(ids).toEqual([...ids].sort());
  const name = shapes.find(s => s.id.startsWith('port:core.send'))!;
  expect(name.y).toBeLessThan(y - pill.height / 2);
  expect(name.y + name.h).toBeGreaterThan(y + pill.height / 2);
  const wall = shapes.find(s => s.id === 'wall:core:0')!;
  expect(wall.x).toBe(frame.box.x - 10);
  // The opposite detour has the whole lane. Below the frame, share the gap with the next frame.
  const below = geo.groups.find(g => g.id === 'pier')!.box.y;
  expect(wall.y + wall.h).toBe((frame.box.y + frame.box.h + below) / 2);
  expect(result.errors).toMatchObject([{ code: 'fallback-failed', message: expect.stringContaining('enters node z') }]);
});

it('retries overlapping runs between different ports in the same frame set', async () => {
  const { doc, layout } = resolved('portograph: 3\ngroups: {core: {ports: [p, q, r, s]}}\nnodes: {}\nlinks: [[core.p, core.r, {id: x}], [core.q, core.s, {id: y}]]',
    'layout: 1\nnodes: {}\ngroups: {core: 1 1}\nports: {core: W p q r s}\nlinks: {x: auto, y: auto}');
  const geo = computeGeometry(doc, layout);
  const pins = geo.ports!.map(p => [p.at[0] + geo.groups[0]!.portPills![p.id]!.width / 2, p.at[1]] as RoutePoint);
  const bend = (p: RoutePoint): RoutePoint => [p[0] + 8, p[1]];
  worker.answers = [['x', 'y'].map((id, i) => {
    const a = pins[i]!, b = pins[i + 2]!;
    return { id, points: [a, bend(a), bend(b), b] };
  }), []];
  const result = await routeLayout(doc, layout);
  expect(worker.answers).toEqual([]);
  expect(result.errors).toEqual([]);
  expect(result.routes.links).toHaveLength(2);
});

it('limits the loop lead before it reaches the inner frame in the worker batch', async () => {
  const { doc, layout } = resolved('portograph: 3\ngroups: {a: {ports: [p]}, b: {parent: a}}\nnodes: {n1: {group: b}, n3: {group: b}}\nlinks: [[a.p, a.p, {id: x}]]',
    'layout: 1\nnodes: {n1: 1 1, n3: 3 1}\nports: {a: E p}\nlinks: {x: auto}');
  worker.posted = [];
  worker.answers = [[]];
  await routeLayout(doc, layout);
  const inner = computeGeometry(doc, layout).groups.find(g => g.id === 'b')!.box;
  const strips = worker.posted[0]!.flatMap(b => b.shapes.filter(s => s.id.startsWith('port:a.p#1:')));
  expect(strips).toHaveLength(2);
  expect(Math.min(...strips.map(s => s.x))).toBeGreaterThan(inner.x + inner.w + 0.5);
});

it.each(['from', 'to'] as const)('names the %s end when an auto lead turns back into its name', async end => {
  const { doc, layout } = resolved('portograph: 3\ngroups: {core: {ports: [input, output]}}\nnodes: {}\nlinks: [[core.input, core.output, {id: wire}]]',
    'layout: 1\nnodes: {}\ngroups: {core: 1 1}\nports: {core: W input output}\nlinks: {wire: auto}');
  const geo = computeGeometry(doc, layout), frame = geo.groups[0]!, [from, to] = geo.ports!;
  const at = (p: typeof from): RoutePoint => [p!.at[0] + frame.portPills![p!.id]!.width / 2, p!.at[1]];
  const a = at(from), b = at(to), x = Math.max(a[0], b[0]) + 8;
  const points: RoutePoint[] = [a, [x, a[1]], [x, b[1]], b];
  const pin = end === 'from' ? a : b;
  points.splice(end === 'from' ? 1 : 3, 0, [pin[0] - 3, pin[1]]);
  worker.answers = [[{ id: 'wire', points }]];
  const result = await routeLayout(doc, layout);
  const issue = { code: 'route-attachment', ids: ['wire', 'core', end === 'from' ? from!.id : to!.id] };
  expect(result.errors).toMatchObject([{ ...issue, end }]);
  expect(checkPicture(doc, layout, result).defects).toMatchObject([issue]);
});

it('refuses a worker path that crosses its own frame after leaving the right way', async () => {
  const { doc, layout } = resolved('portograph: 3\ngroups: {core: {ports: [input, output]}}\nnodes: {}\nlinks: [[core.input, core.output, {id: wire}]]',
    'layout: 1\nnodes: {}\ngroups: {core: 1 1}\nports: {core: W input output}\nlinks: {wire: auto}');
  const geo = computeGeometry(doc, layout), frame = geo.groups[0]!, [from, to] = geo.ports!;
  const at = (p: typeof from): RoutePoint => [p!.at[0] + frame.portPills![p!.id]!.width / 2, p!.at[1]];
  const a = at(from), b = at(to), far = frame.box.x + frame.box.w + 8;
  worker.answers = [[{ id: 'wire', points: [a, [far, a[1]], [far, b[1]], b] }]];
  const result = await routeLayout(doc, layout);
  expect(result.routes.links).toEqual([]);
  expect(result.errors[0]?.message).toContain('crosses the frame of its own end');
});

it('clears a worker path within one pixel of a foreign group port name', async () => {
  const { doc, layout } = resolved('portograph: 3\ngroups: {a: {ports: [p]}, c: {parent: a, ports: [r]}}\nnodes: {n: {group: c}}\nlinks: [[a.p, n, {id: x}]]',
    'layout: 1\nnodes: {n: 1 1}\nports: {a: E p, c: E r}\nlinks: {x: auto}');
  const geo = computeGeometry(doc, layout), [port, foreign] = geo.ports!;
  const [outer, inner] = geo.groups, node = geo.nodes[0]!.box;
  const [x, y] = port!.at, [fx, fy] = foreign!.at;
  const name = inner!.portPills![foreign!.id]!, anchor = x - outer!.portPills![port!.id]!.width / 2;
  const right = fx + name.width / 2 + 2, left = fx - name.width / 2 - 2;
  const end = node.x + node.w, close = fy + name.height / 2 + 0.4;
  worker.answers = [[{ id: 'x', points: [[anchor, y], [right, y], [right, close], [left, close], [left, y], [end, y]] }]];
  const result = await routeLayout(doc, layout);
  expect(result.errors).toEqual([]);
  const points = result.routes.links[0]!.points;
  expect(points.some(p => p[1] >= close + 1)).toBe(true);
  expect(points.some(p => p[1] === close)).toBe(false);
});

it.each([
  { name: 'no path', points: [] as RoutePoint[] },
  { name: 'the same number of shared lines', points: [[54, 90], [54, 229], [310, 229], [310, 224]] as RoutePoint[] },
])('keeps the first path when a retry returns $name', async ({ points }) => {
  const { doc, layout } = resolved('portograph: 3\ngroups: {world: {label: World}, g1: {parent: world, ports: [up]}, g2: {parent: world, ports: [up]}}\nnodes: {hub: {group: world}, n1: {group: g1}, n2: {group: g2}}\nlinks: [[hub, g1.up, {id: x}], [hub, g2.up, {id: y}]]',
    'layout: 1\nnodes: {hub: 1 1, n1: 2 2, n2: 2 3}\nports: {g1: S up, g2: S up}\nlinks: {x: auto, y: auto}');
  worker.answers = [[
    { id: 'x', points: [[70, 90], [70, 229], [180, 229], [180, 224]] },
    { id: 'y', points: [[50, 90], [50, 229], [310, 229], [310, 224]] },
  ], [{ id: 'y', points }]];
  const result = await routeLayout(doc, layout);
  expect(worker.answers).toEqual([]);
  expect(result.routes.links.map(l => l.id)).toEqual(['x', 'y']);
  expect(result.routes.links.find(l => l.id === 'y')?.points[0]).toEqual([50, 90]);
});
