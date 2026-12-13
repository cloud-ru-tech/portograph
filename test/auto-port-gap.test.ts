import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom';
import {
  autoLayout, evaluate, makeNetwork, parseTopology, renderAutoDrawio, renderAutoSvg,
  restoreAutoLayout, saveAutoLayout,
} from '../src/index.js';
import { compose } from '../src/auto/evaluate.js';
import { improvePlacement } from '../src/auto/local.js';
import { center, placeScene } from '../src/auto/place.js';
import type { Drawing, Face, Terminal } from '../src/auto/types.js';
import type { InputDocument } from '../src/schema.js';

interface MeasuredPort {
  id: string;
  owner: string;
  side: Face;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface FaceGap {
  owner: string;
  side: Face;
  count: number;
  first: string;
  second: string;
  firstSpan: number;
  secondSpan: number;
  gap: number;
}

const SIDE_FROM_DRAWIO: Readonly<Record<string, Face>> = {
  top: 'N',
  bottom: 'S',
  left: 'W',
  right: 'E',
};

function parseXml(text: string) {
  const errors: string[] = [];
  const doc = new DOMParser({
    onError: (_level, message) => { errors.push(String(message)); },
  }).parseFromString(text, 'text/xml');
  expect(errors).toEqual([]);
  return doc;
}

function elements(root: XmlDocument | XmlElement, tag: string): XmlElement[] {
  return Array.from(root.getElementsByTagName(tag));
}

function svgNamedPorts(svg: string): MeasuredPort[] {
  const doc = parseXml(svg);
  const ports: MeasuredPort[] = [];
  for (const group of elements(doc, 'g')) {
    const cls = group.getAttribute('class') ?? '';
    if (!cls.includes('pg-port') || group.getAttribute('data-kind') !== 'named') continue;
    const rect = elements(group, 'rect')[0];
    if (!rect) continue;
    ports.push({
      id: group.getAttribute('data-id')!,
      owner: group.getAttribute('data-owner')!,
      side: group.getAttribute('data-side') as Face,
      x: Number(rect.getAttribute('x')),
      y: Number(rect.getAttribute('y')),
      w: Number(rect.getAttribute('width')),
      h: Number(rect.getAttribute('height')),
    });
  }
  return ports;
}

function drawioNamedPorts(xml: string, drawing: Drawing): MeasuredPort[] {
  const doc = parseXml(xml);
  interface BodyGeom { parent: string; x: number; y: number; w: number; h: number }
  interface RawPort {
    id: string;
    owner: string;
    side: Face;
    parent: string;
    relative: boolean;
    x: number;
    y: number;
    ox: number;
    oy: number;
    w: number;
    h: number;
  }
  const bodies = new Map<string, BodyGeom>();
  const rawPorts: RawPort[] = [];
  for (const obj of elements(doc, 'object')) {
    const kind = obj.getAttribute('pg-kind');
    if (kind !== 'node' && kind !== 'group' && kind !== 'port') continue;
    const cell = elements(obj, 'mxCell')[0];
    const geom = cell ? elements(cell, 'mxGeometry')[0] : undefined;
    if (!cell || !geom) continue;
    const parent = cell.getAttribute('parent') ?? '';
    const x = Number(geom.getAttribute('x') ?? 0);
    const y = Number(geom.getAttribute('y') ?? 0);
    const w = Number(geom.getAttribute('width') ?? 0);
    const h = Number(geom.getAttribute('height') ?? 0);
    if (kind === 'node' || kind === 'group') {
      bodies.set(obj.getAttribute('id')!, { parent, x, y, w, h });
      continue;
    }
    const offset = elements(geom, 'mxPoint').find(p => p.getAttribute('as') === 'offset');
    const node = obj.getAttribute('pg-node')!;
    const pgId = obj.getAttribute('pg-id') ?? '';
    const port = pgId.startsWith(`${node}:`) ? pgId.slice(node.length + 1) : obj.getAttribute('pg-port')!;
    const side = SIDE_FROM_DRAWIO[obj.getAttribute('pg-side') ?? ''];
    if (!side) throw new Error(`Unexpected draw.io pg-side on ${node}.${port}`);
    rawPorts.push({
      id: `${node}.${port}`,
      owner: node,
      side,
      parent,
      relative: geom.getAttribute('relative') === '1',
      x,
      y,
      ox: Number(offset?.getAttribute('x') ?? 0),
      oy: Number(offset?.getAttribute('y') ?? 0),
      w,
      h,
    });
  }
  const absoluteBody = (cellId: string): { x: number; y: number; w: number; h: number } => {
    const body = bodies.get(cellId);
    if (!body) return { x: 0, y: 0, w: 0, h: 0 };
    if (bodies.has(body.parent)) {
      const parent = absoluteBody(body.parent);
      return { x: parent.x + body.x, y: parent.y + body.y, w: body.w, h: body.h };
    }
    return { x: body.x, y: body.y, w: body.w, h: body.h };
  };
  // draw.io body coordinates are offset by canvas origin; shift back into drawing space to match SVG.
  const world = drawing.canvas;
  return rawPorts.map(p => {
    const owner = absoluteBody(p.parent);
    const localX = p.relative ? owner.x + p.x * owner.w + p.ox : owner.x + p.x;
    const localY = p.relative ? owner.y + p.y * owner.h + p.oy : owner.y + p.y;
    return {
      id: p.id,
      owner: p.owner,
      side: p.side,
      x: localX + world.x,
      y: localY + world.y,
      w: p.w,
      h: p.h,
    };
  });
}

function faceGaps(ports: readonly MeasuredPort[]): FaceGap[] {
  const byFace = new Map<string, MeasuredPort[]>();
  for (const port of ports) {
    const key = `${port.owner}:${port.side}`;
    const list = byFace.get(key);
    if (list) list.push(port);
    else byFace.set(key, [port]);
  }
  const gaps: FaceGap[] = [];
  for (const list of byFace.values()) {
    if (list.length < 2) continue;
    const side = list[0]!.side;
    const horizontal = side === 'N' || side === 'S';
    const axis = horizontal ? 'x' : 'y';
    const size = horizontal ? 'w' : 'h';
    const ordered = [...list].sort((a, b) => a[axis] - b[axis]);
    for (let i = 1; i < ordered.length; i++) {
      const first = ordered[i - 1]!, second = ordered[i]!;
      gaps.push({
        owner: first.owner,
        side,
        count: ordered.length,
        first: first.id,
        second: second.id,
        firstSpan: first[size],
        secondSpan: second[size],
        gap: second[axis] - (first[axis] + first[size]),
      });
    }
  }
  return gaps;
}

function measureDrawing(doc: InputDocument, drawing: Drawing) {
  const rawPorts: MeasuredPort[] = drawing.pins
    .filter((p): p is Terminal => p.kind === 'named')
    .map(p => ({ id: p.id, owner: p.owner, side: p.side, x: p.x, y: p.y, w: p.w, h: p.h }));
  const svg = renderAutoSvg(drawing, 'light', { legend: false });
  const drawio = renderAutoDrawio(drawing, 'light', doc, { legend: false });
  const svgPorts = svgNamedPorts(svg);
  const drawioPorts = drawioNamedPorts(drawio, drawing);
  expect(svgPorts).toHaveLength(rawPorts.length);
  expect(drawioPorts).toHaveLength(rawPorts.length);
  const svgById = new Map(svgPorts.map(p => [p.id, p]));
  for (const dp of drawioPorts) {
    const sp = svgById.get(dp.id);
    expect(sp, `matching SVG port for ${dp.id}`).toBeDefined();
    expect(dp.side).toBe(sp!.side);
    expect(dp.x).toBeCloseTo(sp!.x, 5);
    expect(dp.y).toBeCloseTo(sp!.y, 5);
    expect(dp.w).toBeCloseTo(sp!.w, 5);
    expect(dp.h).toBeCloseTo(sp!.h, 5);
  }
  return {
    raw: faceGaps(rawPorts),
    svg: faceGaps(svgPorts),
    drawio: faceGaps(drawioPorts),
    svgPorts,
    drawioPorts,
  };
}

describe('named port pill separation across SVG and draw.io exports', () => {
  it('preserves 4 px routing gap and 9 px visible pill gap when 4 horizontal pills stack on a switch side', () => {
    const doc = parseTopology(`sheet: { flow: LR }
nodes:
  sw: { label: Core Switch, ports: [eth1, eth2, eth3, eth4, up1] }
  up: { label: Router, ports: [lan] }
  h1: { label: Host 1, ports: [nic0] }
  h2: { label: Host 2, ports: [nic0] }
  h3: { label: Host 3, ports: [nic0] }
  h4: { label: Host 4, ports: [nic0] }
links:
  - [up.lan, sw.up1]
  - [sw.eth1, h1.nic0]
  - [sw.eth2, h2.nic0]
  - [sw.eth3, h3.nic0]
  - [sw.eth4, h4.nic0]`);
    const { recommended } = autoLayout(doc);
    const measured = measureDrawing(doc, recommended.drawing);
    const sideRaw = measured.raw.filter(g => g.owner === 'sw' && (g.side === 'E' || g.side === 'W'));
    const sideSvg = measured.svg.filter(g => g.owner === 'sw' && (g.side === 'E' || g.side === 'W'));
    const sideDrawio = measured.drawio.filter(g => g.owner === 'sw' && (g.side === 'E' || g.side === 'W'));
    expect(sideRaw).toHaveLength(3);
    expect(sideSvg).toHaveLength(3);
    expect(sideDrawio).toHaveLength(3);
    for (const g of sideRaw) {
      expect(g.firstSpan).toBe(16);
      expect(g.gap).toBeGreaterThanOrEqual(4 - 1e-6);
    }
    for (const g of [...sideSvg, ...sideDrawio]) {
      expect(g.firstSpan).toBe(11);
      expect(g.secondSpan).toBe(11);
      expect(g.gap).toBeGreaterThanOrEqual(9 - 1e-6);
    }
    const restored = restoreAutoLayout(doc, saveAutoLayout(doc, recommended.drawing));
    expect(renderAutoSvg(restored, 'light', { legend: false }))
      .toBe(renderAutoSvg(recommended.drawing, 'light', { legend: false }));
    expect(renderAutoDrawio(restored, 'light', doc, { legend: false }))
      .toBe(renderAutoDrawio(recommended.drawing, 'light', doc, { legend: false }));
  });

  it.each([2, 3, 4, 5, 6])('keeps visible W/E gaps across %i stacked horizontal port pills', count => {
    const names = Array.from({ length: count }, (_, i) => `p${i + 1}`);
    const ports = `[${names.join(', ')}]`;
    const links = names.map(name => `  - [sw1.${name}, sw2.${name}]`).join('\n');
    const doc = parseTopology(`sheet: { flow: LR }
nodes:
  sw1: { label: Switch A, ports: ${ports} }
  sw2: { label: Switch B, ports: ${ports} }
links:
${links}`);
    const { recommended } = autoLayout(doc);
    const measured = measureDrawing(doc, recommended.drawing);
    expect(measured.raw).toHaveLength(2 * (count - 1));
    for (const g of measured.raw) {
      expect(g.side === 'E' || g.side === 'W').toBe(true);
      expect(g.gap).toBeGreaterThanOrEqual(4 - 1e-6);
    }
    for (const g of [...measured.svg, ...measured.drawio]) {
      expect(g.gap).toBeGreaterThanOrEqual(9 - 1e-6);
    }
  });

  it('preserves visible N/S gaps for both flat short labels and outward-rotated pills', () => {
    const doc = parseTopology(`sheet: { flow: TB }
nodes:
  sw:
    label: Switch
    ports:
      - { name: p1, label: "1" }
      - { name: p2, label: "2" }
      - { name: p3, label: "3" }
      - { name: p4, label: "4" }
  h1: { label: Host 1, ports: [a] }
  h2: { label: Host 2, ports: [a] }
  h3: { label: Host 3, ports: [a] }
  h4: { label: Host 4, ports: [a] }
links:
  - [sw.p1, h1.a]
  - [sw.p2, h2.a]
  - [sw.p3, h3.a]
  - [sw.p4, h4.a]`);
    const { recommended, alternatives } = autoLayout(doc);
    const candidates = [recommended, ...alternatives];
    const flat = candidates.find(c =>
      c.portOrientation !== 'outward' &&
      c.drawing.pins.filter(p => p.owner === 'sw' && (p.side === 'N' || p.side === 'S')).length >= 2);
    const outward = candidates.find(c =>
      c.portOrientation === 'outward' &&
      c.drawing.pins.filter(p => p.owner === 'sw' && (p.side === 'N' || p.side === 'S')).length >= 2);
    expect(flat).toBeDefined();
    expect(outward).toBeDefined();

    const flatMeasured = measureDrawing(doc, flat!.drawing);
    for (const g of [...flatMeasured.raw, ...flatMeasured.svg, ...flatMeasured.drawio]) {
      expect(g.gap).toBeGreaterThanOrEqual(4 - 1e-6);
    }

    const outwardMeasured = measureDrawing(doc, outward!.drawing);
    const outwardNS = outwardMeasured.svg.filter(g => g.owner === 'sw' && (g.side === 'N' || g.side === 'S'));
    expect(outwardNS.length).toBeGreaterThan(0);
    for (const g of outwardMeasured.raw) {
      expect(g.gap).toBeGreaterThanOrEqual(4 - 1e-6);
    }
    for (const g of [...outwardMeasured.svg, ...outwardMeasured.drawio]) {
      expect(g.gap).toBeGreaterThanOrEqual(9 - 1e-6);
    }
  });

  it('keeps at least 4 px visible separation between stacked shared (fan) named ports', () => {
    const doc = parseTopology(`sheet: { flow: LR }
nodes:
  sw: { label: Switch, ports: [p1, p2, p3, p4] }
  a: { label: Peer A, ports: [a1, a2, a3, a4] }
  b: { label: Peer B, ports: [b1, b2, b3, b4] }
links:
  - [sw.p1, a.a1]
  - [sw.p1, b.b1]
  - [sw.p2, a.a2]
  - [sw.p2, b.b2]
  - [sw.p3, a.a3]
  - [sw.p3, b.b3]
  - [sw.p4, a.a4]
  - [sw.p4, b.b4]`);
    const { recommended } = autoLayout(doc);
    expect(recommended.drawing.pins.filter(p => p.owner === 'sw' && p.fan)).toHaveLength(4);
    const measured = measureDrawing(doc, recommended.drawing);
    expect(measured.raw.length).toBeGreaterThanOrEqual(3);
    for (const g of [...measured.raw, ...measured.svg, ...measured.drawio]) {
      expect(g.gap).toBeGreaterThanOrEqual(4 - 1e-6);
    }
  });

  it('preserves port pill separation after local alignment moves on 4-port side banks', () => {
    const doc = parseTopology(`nodes:
  a: { label: Switch A, ports: [p1, p2, p3, p4] }
  b: { label: Switch B, ports: [p1, p2, p3, p4] }
links:
  - [a.p1, b.p1]
  - [a.p2, b.p2]
  - [a.p3, b.p3]
  - [a.p4, b.p4]`);
    const net = makeNetwork(doc);
    const plan = new Map<string, { side: Face; order: number }>([
      ['a.p1', { side: 'E', order: 0 }], ['a.p2', { side: 'E', order: 1 }],
      ['a.p3', { side: 'E', order: 2 }], ['a.p4', { side: 'E', order: 3 }],
      ['b.p1', { side: 'W', order: 0 }], ['b.p2', { side: 'W', order: 1 }],
      ['b.p3', { side: 'W', order: 2 }], ['b.p4', { side: 'W', order: 3 }],
    ]);
    const scene = placeScene(net, n => ({
      a: { x: 0, y: 0, w: n.items[0]!.w, h: 160 },
      b: { x: 260, y: 36, w: n.items[1]!.w, h: n.items[1]!.h },
    }), 0, false, undefined, plan);
    const ends = new Map(scene.pins.map(p => [p.id, center(p)]));
    const initial = compose(net, scene, net.links.map(l => ({ ...l, points: [ends.get(l.from)!, ends.get(l.to)!] })));
    const seed = { drawing: initial, ...evaluate(net, initial) };
    expect(seed.errors).toEqual([]);
    const improved = improvePlacement(net, seed);
    expect(improved?.actions).toContain('align');
    const measured = measureDrawing(doc, improved!.drawing);
    expect(measured.raw).toHaveLength(6);
    for (const g of measured.raw) {
      expect(g.gap).toBeGreaterThanOrEqual(4 - 1e-6);
    }
    for (const g of [...measured.svg, ...measured.drawio]) {
      expect(g.gap).toBeGreaterThanOrEqual(9 - 1e-6);
    }
  });
});
