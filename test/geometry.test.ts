import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { channelBandSize, checkLayoutText, computeGeometry, DEFAULT_STYLE, linkIds, parseInput } from '../src/index.js';
import type { Box, Geometry, InputDocument } from '../src/index.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/layout/${name}`, import.meta.url), 'utf8');
const example = (name: string) => readFileSync(new URL(`../docs/examples/layout/${name}`, import.meta.url), 'utf8');

function geometry(input: InputDocument, text: string, options = {}): Geometry {
  const r = checkLayoutText(input, text);
  expect(r.errors).toEqual([]);
  return computeGeometry(input, r.resolved!, options);
}
/** The ntp example, with `auto` for the 280 links that it does not give. */
function ntpGeometry(): { input: InputDocument; geo: Geometry } {
  const input = parseInput(fixture('ntp.yaml'));
  let text = example('ntp.partial.layout.yaml');
  const given = new Set([...text.matchAll(/^ {2}(\S+):/gm)].map(m => m[1]));
  for (const id of linkIds(input)) if (!given.has(id)) text += `  ${id}: auto\n`;
  return { input, geo: geometry(input, text) };
}

const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (outer: Box, inner: Box, gap = 0) =>
  inner.x - outer.x >= gap && inner.y - outer.y >= gap && outer.x + outer.w - (inner.x + inner.w) >= gap && outer.y + outer.h - (inner.y + inner.h) >= gap;

function checkInvariants(input: InputDocument, geo: Geometry): void {
  for (let i = 0; i < geo.nodes.length; i++) for (let j = i + 1; j < geo.nodes.length; j++) {
    expect(overlap(geo.nodes[i]!.box, geo.nodes[j]!.box), `${geo.nodes[i]!.id} / ${geo.nodes[j]!.id}`).toBe(false);
  }
  const group = new Map(geo.groups.map(g => [g.id, g]));
  for (const n of geo.nodes) {
    for (let g: string | undefined = input.nodes[n.id]!.group; g !== undefined; g = input.groups[g]!.parent) {
      if (group.has(g)) expect(inside(group.get(g)!.box, n.box, DEFAULT_STYLE.framePad), `${n.id} in ${g}`).toBe(true);
    }
  }
  for (const g of geo.groups) {
    if (g.parent) expect(inside(group.get(g.parent)!.box, g.box, DEFAULT_STYLE.framePad), `${g.id} in ${g.parent}`).toBe(true);
    expect(inside(g.box, g.label.box), `label of ${g.id}`).toBe(true);
    for (const n of geo.nodes) expect(overlap(g.label.box, n.box), `label of ${g.id} / ${n.id}`).toBe(false);
  }
  for (let i = 0; i < geo.groups.length; i++) for (let j = i + 1; j < geo.groups.length; j++) {
    const a = geo.groups[i]!, b = geo.groups[j]!;
    const nested = inside(a.box, b.box) || inside(b.box, a.box);
    if (!nested) expect(overlap(a.box, b.box), `${a.id} / ${b.id}`).toBe(false);
  }
  for (const n of geo.nodes) expect(inside({ x: 0, y: 0, w: geo.width, h: geo.height }, n.box)).toBe(true);
}

describe('geometry of the examples', () => {
  it('hybrid-platform: no overlap, members in frames, spans centred', () => {
    const input = parseInput(fixture('hybrid-platform.yaml'));
    const geo = geometry(input, example('hybrid-platform.layout.yaml'));
    checkInvariants(input, geo);
    expect(geo.rows).toHaveLength(7);
    expect(geo.cols).toHaveLength(5);
    expect(geo.channels.map(c => c.name)).toEqual(['h0', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'v0', 'v1', 'v2', 'v3', 'v4', 'v5']);
    const api = geo.nodes.find(n => n.id === 'api')!;
    const col2 = geo.cols[1]!, col3 = geo.cols[2]!;
    expect(api.box.x + api.box.w / 2).toBe((col2.start + col3.start + col3.size) / 2);
    expect(api.points).toEqual({ N: 1, E: 0, S: 2, W: 0 });
  });
  it('ntp: 106 nodes, nested groups, no overlap, members in frames', () => {
    const { input, geo } = ntpGeometry();
    expect(geo.nodes).toHaveLength(106);
    checkInvariants(input, geo);
    const na = geo.groups.find(g => g.id === 'na')!, loc4 = geo.groups.find(g => g.id === 'loc4')!, loc4ntp = geo.groups.find(g => g.id === 'loc4ntp')!;
    expect(loc4.parent).toBe('na');
    expect(loc4ntp.depth).toBe(2);
    // na and loc4 share the left edge (column 1) and the top edge (row 8): two frame lines in v0 and h7.
    expect(loc4.box.x - na.box.x).toBe(DEFAULT_STYLE.framePad);
    expect(loc4.box.y - na.box.y).toBeGreaterThanOrEqual(DEFAULT_STYLE.framePad + DEFAULT_STYLE.groupFont.lineHeight);
  });
  it('policy-f-orf: two parallel links give two lanes in v1', () => {
    const input = parseInput(fixture('policy-f-orf.yaml'));
    const geo = geometry(input, example('policy-f-orf.layout.yaml'));
    checkInvariants(input, geo);
    expect(geo.channels.find(c => c.name === 'v1')!.lanes).toBe(2);
  });
  it('is deterministic', () => {
    const a = JSON.stringify(ntpGeometry().geo), b = JSON.stringify(ntpGeometry().geo);
    expect(a).toBe(b);
    expect(JSON.parse(a)).toEqual(ntpGeometry().geo);
  });
});

const SMALL = parseInput(`portograf: 1
sheet: {nodeLabelWrap: 0} # Keep sw wider than the tracks it spans.
groups:
  site: {label: Site}
  core: {parent: site, label: Core}
  edge: {label: Edge}
nodes:
  r1: {group: core, label: R1}
  r2: {group: core, label: R2}
  sw: {group: site, label: A switch with a very long label for the span}
  e1: {group: edge, label: E1, icon: cloud}
links:
  - [r1, r2]
  - [r1, sw]
  - [r2, e1]
`);

describe('geometry steps', () => {
  it('an empty track is one unit of space (emptyTrack); its channels stay', () => {
    const geo = geometry(SMALL, `layout: 1
nodes: {r1: 1 1, r2: 1 3, sw: 3 1-3, e1: 5 5}
links: {r1~r2: E W, r1~sw: S N, r2~e1: E N h4}
`);
    expect(geo.rows.map(r => r.index)).toEqual([1, 2, 3, 4, 5]);
    expect(geo.rows[1]!.size).toBe(DEFAULT_STYLE.emptyTrack);
    expect(geo.rows[3]!.size).toBe(DEFAULT_STYLE.emptyTrack);
    expect(geo.cols[3]!.size).toBe(DEFAULT_STYLE.emptyTrack);
    expect(geo.cols[1]!.size).toBeGreaterThan(0); // column 2 has a cell of the span of sw: it is not empty
    expect(geo.channels.filter(c => c.axis === 'h')).toHaveLength(6);
    expect(geo.channels.find(c => c.name === 'h1')!.size).toBeGreaterThan(0);
    checkInvariants(SMALL, geo);
  });
  it('two empty rows give two units of space; the unit is a style value', () => {
    const text = (gap: number) => `layout: 1\nnodes: {r1: 1 1, r2: 1 3, sw: ${2 + gap} 1-3, e1: ${2 + gap} 5}\nlinks: {r1~r2: E W, r1~sw: S N, r2~e1: E N}\n`;
    const top = (g: ReturnType<typeof geometry>) => g.nodes.find(n => n.id === 'sw')!.box.y;
    const [g0, g1, g2] = [0, 1, 2].map(gap => geometry(SMALL, text(gap))) as [Geometry, Geometry, Geometry];
    const unit = (a: ReturnType<typeof geometry>, b: ReturnType<typeof geometry>) => top(b) - top(a);
    expect(unit(g0, g1)).toBeGreaterThanOrEqual(DEFAULT_STYLE.emptyTrack);
    // The second empty row adds one unit and one more empty channel.
    expect(unit(g1, g2)).toBe(DEFAULT_STYLE.emptyTrack + DEFAULT_STYLE.minChannel);
    const small = geometry(SMALL, text(1), { style: { emptyTrack: 10 } });
    expect(small.rows[1]!.size).toBe(10);
  });
  it('a span grows its tracks when the node does not fit', () => {
    const geo = geometry(SMALL, 'layout: 1\nnodes: {r1: 1 1, r2: 1 2, sw: 2 1-2, e1: 3 3}\nlinks: {r1~r2: E W, r1~sw: S N, r2~e1: E N}\n');
    const sw = geo.nodes.find(n => n.id === 'sw')!;
    const c1 = geo.cols[0]!, c2 = geo.cols[1]!;
    expect(c2.start + c2.size - c1.start).toBe(sw.box.w);
    expect(Math.abs(c1.size - c2.size)).toBeLessThanOrEqual(1);
    expect(sw.box.w).toBeGreaterThan(2 * DEFAULT_STYLE.minNodeWidth);
    checkInvariants(SMALL, geo);
  });
  it('an explicit group rectangle gives a larger frame', () => {
    const text = 'layout: 1\nnodes: {r1: 1 1, r2: 1 2, sw: 2 1-2, e1: 4 4}\nlinks: {r1~r2: E W, r1~sw: S N, r2~e1: auto}\n';
    const plain = geometry(SMALL, text), wide = geometry(SMALL, `${text}groups: {edge: 3-4 3-4}\n`);
    const edge = (g: Geometry) => g.groups.find(x => x.id === 'edge')!;
    expect(edge(plain).explicit).toBe(false);
    expect(edge(wide).explicit).toBe(true);
    expect(edge(wide).cell).toEqual({ rows: { start: 3, end: 4 }, cols: { start: 3, end: 4 } });
    checkInvariants(SMALL, wide);
  });
  it('the lane count is an input: more lanes make the channel wider', () => {
    const text = 'layout: 1\nnodes: {r1: 1 1, r2: 1 2, sw: 2 1-2, e1: 3 3}\nlinks: {r1~r2: E W, r1~sw: S N, r2~e1: E N}\n';
    const base = geometry(SMALL, text);
    const more = geometry(SMALL, text, { lanes: { v1: 20 } });
    const v1 = (g: Geometry) => g.channels.find(c => c.name === 'v1')!;
    expect(v1(base).lanes).toBe(1);
    expect(v1(more).lanes).toBe(20);
    expect(v1(base).size).toBe(DEFAULT_STYLE.minChannel);
    expect(v1(more).size).toBe(channelBandSize(20, 0, 0, DEFAULT_STYLE));
    expect(v1(more).size).toBe(21 * DEFAULT_STYLE.laneGap);
    expect(v1(more).laneRegion.end - v1(more).laneRegion.start).toBeGreaterThanOrEqual(21 * DEFAULT_STYLE.laneGap);
  });
  it('text measurement is one replaceable function', () => {
    const text = 'layout: 1\nnodes: {r1: 1 1, r2: 1 2, sw: 2 1-2, e1: 3 3}\nlinks: {r1~r2: E W, r1~sw: S N, r2~e1: E N}\n';
    const geo = geometry(SMALL, text, { measure: (t: string) => ({ width: t.length * 20, height: 30 }) });
    expect(geo.nodes.find(n => n.id === 'r1')!.box.w).toBe(Math.max(DEFAULT_STYLE.minNodeWidth, 40 + 2 * DEFAULT_STYLE.nodePadX));
    expect(geo.nodes.find(n => n.id === 'sw')!.label.box.w).toBe(44 * 20);
  });
  it('ports per side make the node larger', () => {
    const input = parseInput(`portograf: 1
groups: {g: {}}
nodes:
  hub: {group: g, ports: [a, b, c, d, e, f, g, h, i, j, k, l]}
  leaf: {group: g}
links: [[hub.a, leaf], [hub.b, leaf], [hub.c, leaf], [hub.d, leaf], [hub.e, leaf], [hub.f, leaf], [hub.g, leaf], [hub.h, leaf], [hub.i, leaf], [hub.j, leaf], [hub.k, leaf], [hub.l, leaf]]
`);
    const routes = linkIds(input).map(id => `  ${id}: P W`).join('\n');
    const geo = geometry(input, `layout: 1\nnodes: {hub: 1 1, leaf: 1 2}\nports: {hub: E a b c d e f g h i j k l}\nlinks:\n${routes}\n`);
    const hub = geo.nodes.find(n => n.id === 'hub')!;
    expect(hub.points.E).toBe(12);
    expect(hub.box.h).toBeGreaterThanOrEqual(13 * DEFAULT_STYLE.portPitch);
    expect(geo.nodes.find(n => n.id === 'leaf')!.points.W).toBe(12);
  });
  it('nested frames with shared edges do not touch', () => {
    const input = parseInput(`portograf: 1
groups: {a: {}, b: {parent: a}, c: {parent: b}}
nodes: {n: {group: c}}
links: []
`);
    const geo = geometry(input, 'layout: 1\nnodes: {n: 1 1}\nlinks: {}\n');
    const [a, b, c] = geo.groups;
    expect(inside(a!.box, b!.box, DEFAULT_STYLE.framePad)).toBe(true);
    expect(inside(b!.box, c!.box, DEFAULT_STYLE.framePad)).toBe(true);
    expect(geo.channels.find(ch => ch.name === 'v0')!.frames.map(f => f.group)).toEqual(['a', 'b', 'c']);
    checkInvariants(input, geo);
  });
});
