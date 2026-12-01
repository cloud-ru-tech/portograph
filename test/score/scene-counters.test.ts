import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, score } from '../../src/index.js';
import type { LayoutModel } from '../../src/index.js';
import { placePortPill } from '../../src/geometry/index.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { empty, link, node } from './fixtures.js';

const run = (yaml: string): Promise<LayoutModel> =>
  layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });

const fixture = (name: string): string =>
  readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');

describe('scene counters on synthetic fixtures (field-2026-12 ticket 08)', () => {
  it('counts linkOverForeignPill on scene-counter-link-over-foreign-pill', async () => {
    const clean = await run(fixture('scene-counter-link-over-foreign-pill'));
    const cleanReport = score(clean).snapshot;
    expect(cleanReport.passed).toBe(true);
    expect(cleanReport.counters.removedLinks).toBe(0);
    expect(cleanReport.counters.linkOverForeignPill).toBe(0);
    expect(cleanReport.counters.linkOverForeignName).toBe(0);

    // Put the overlay link on its straight face-to-face chord across transit's top port pill (above transit's name).
    const straight = structuredClone(clean);
    const overlay = straight.links.find(item => item.layer === 'overlay')!;
    const from = overlay.path!.segments[0]!.from;
    const to = overlay.path!.segments.at(-1)!.to;
    overlay.path!.segments = [{ from: { ...from }, to: { ...to }, owner: { ...overlay.owner } }];
    const report = score(straight).snapshot;
    expect(report.passed).toBe(true);
    expect(report.Q).toBe(cleanReport.Q);
    expect(report.counters.linkOverForeignPill).toBe(1);
    expect(report.counters.linkOverForeignName).toBe(0);
    expect(report.counters.pillOverNodeName).toBe(0);
    expect(report.counters.pillOverPill).toBe(0);
    expect(report.counters.nodeOutsideFrame).toBe(0);
    const advisory = report.advisories.find(item => item.metric === 'linkOverForeignPill');
    expect(advisory).toEqual({
      metric: 'linkOverForeignPill',
      actual: 1,
      target: 0,
      relation: '<=',
      elements: [[overlay.id, 'transit.uplink-port-01#1']],
    });
    expect(report.advisories.some(item => item.metric === 'linkOverForeignName')).toBe(false);
  });

  it('counts linkOverForeignName on scene-counter-link-over-foreign-name', async () => {
    const model = await run(fixture('scene-counter-link-over-foreign-name'));
    const report = score(model).snapshot;
    expect(report.passed).toBe(true);
    expect(report.counters.removedLinks).toBe(0);
    expect(report.counters.linkOverForeignName).toBe(1);
    expect(report.counters.linkOverForeignPill).toBe(0);
    expect(report.counters.pillOverNodeName).toBe(0);
    expect(report.counters.pillOverPill).toBe(0);
    expect(report.counters.nodeOutsideFrame).toBe(0);
    const advisory = report.advisories.find(item => item.metric === 'linkOverForeignName');
    expect(advisory).toEqual({
      metric: 'linkOverForeignName',
      actual: 1,
      target: 0,
      relation: '<=',
      elements: [[expect.any(String), 'transit']],
    });
  });

  it('counts pillOverNodeName (own node and foreign node) on scene-counter-pill-over-node-name', async () => {
    const clean = await run(fixture('scene-counter-pill-over-node-name'));
    const cleanReport = score(clean).snapshot;
    expect(cleanReport.passed).toBe(true);
    expect(cleanReport.counters.pillOverNodeName).toBe(0);

    // Move router-a's own port pill over router-a's measured name box.
    const ownHit = structuredClone(clean);
    const nameLabel = ownHit.labels.find(item => item.role === 'node' && item.owner.kind === 'node' && item.owner.id === 'router-a')!;
    const ownPill = ownHit.nodes['router-a']!.ports.find(p => p.pill !== undefined)!.pill!;
    ownPill.bounds = { x: nameLabel.bounds!.x, y: nameLabel.bounds!.y, width: ownPill.bounds.width, height: ownPill.bounds.height };
    const ownReport = score(ownHit).snapshot;
    expect(ownReport.counters.pillOverNodeName).toBe(1);
    expect(ownReport.advisories.find(item => item.metric === 'pillOverNodeName')).toEqual({
      metric: 'pillOverNodeName',
      actual: 1,
      target: 0,
      relation: '<=',
      elements: [['router-a.uplink-port-01#1', 'router-a']],
    });

    // Also move switch-a's pill onto router-a's name box: both own and foreign pills are counted.
    const bothHit = structuredClone(ownHit);
    const foreignPill = bothHit.nodes['switch-a']!.ports.find(p => p.pill !== undefined)!.pill!;
    foreignPill.bounds = { x: nameLabel.bounds!.x, y: nameLabel.bounds!.y, width: foreignPill.bounds.width, height: foreignPill.bounds.height };
    const bothReport = score(bothHit).snapshot;
    expect(bothReport.counters.pillOverNodeName).toBe(2);
    expect(bothReport.advisories.find(item => item.metric === 'pillOverNodeName')?.elements).toEqual([
      ['router-a.uplink-port-01#1', 'router-a'],
      ['switch-a.uplink#1', 'router-a'],
    ]);
  });

  it('counts pillOverPill (same node and cross node) on scene-counter-pill-over-pill', async () => {
    const clean = await run(fixture('scene-counter-pill-over-pill'));
    const cleanReport = score(clean).snapshot;
    expect(cleanReport.passed).toBe(true);
    expect(cleanReport.counters.pillOverPill).toBe(0);

    // Overlap router-a's two pills on the same node.
    const sameNode = structuredClone(clean);
    const [p0, p1] = sameNode.nodes['router-a']!.ports.filter(p => p.pill !== undefined);
    p1!.pill!.bounds = { ...p0!.pill!.bounds };
    const sameReport = score(sameNode).snapshot;
    expect(sameReport.counters.pillOverPill).toBe(1);
    expect(sameReport.advisories.find(item => item.metric === 'pillOverPill')).toEqual({
      metric: 'pillOverPill',
      actual: 1,
      target: 0,
      relation: '<=',
      elements: [['router-a.eth0#1', 'router-a.eth1#1']],
    });

    // Overlap a pill on router-b with router-a.eth0#1 (cross-node).
    const crossNode = structuredClone(clean);
    const pillA = crossNode.nodes['router-a']!.ports.find(p => p.ref.name === 'eth0')!.pill!;
    const pillB = crossNode.nodes['router-b']!.ports.find(p => p.ref.name === 'eth0')!.pill!;
    pillB.bounds = { ...pillA.bounds };
    const crossReport = score(crossNode).snapshot;
    expect(crossReport.counters.pillOverPill).toBe(1);
    expect(crossReport.advisories.find(item => item.metric === 'pillOverPill')?.elements).toEqual([
      ['router-a.eth0#1', 'router-b.eth0#1'],
    ]);
  });

  it('counts nodeOutsideFrame (drawn frame and plain group) on scene-counter-node-outside-frame', async () => {
    const clean = await run(fixture('scene-counter-node-outside-frame'));
    const cleanReport = score(clean).snapshot;
    expect(cleanReport.passed).toBe(true);
    expect(clean.frames?.some(frame => frame.id === 'zone')).toBe(true);
    expect(cleanReport.counters.nodeOutsideFrame).toBe(0);

    // Move leaf-1 outside its drawn frame `zone`.
    const outsideFrame = structuredClone(clean);
    const zoneFrame = outsideFrame.frames!.find(frame => frame.id === 'zone')!;
    outsideFrame.nodes['leaf-1']!.bounds!.x = zoneFrame.box.x + zoneFrame.box.width + 20;
    const frameReport = score(outsideFrame).snapshot;
    expect(frameReport.counters.nodeOutsideFrame).toBe(1);
    expect(frameReport.advisories.find(item => item.metric === 'nodeOutsideFrame')).toEqual({
      metric: 'nodeOutsideFrame',
      actual: 1,
      target: 0,
      relation: '<=',
      elements: [['leaf-1', 'zone']],
    });

    // Also move gw-1 outside its plain group `edge`.
    const both = structuredClone(outsideFrame);
    const edgeGroup = both.groups.edge!;
    both.nodes['gw-1']!.bounds!.y = edgeGroup.bounds!.y - both.nodes['gw-1']!.bounds!.height - 10;
    const bothReport = score(both).snapshot;
    expect(bothReport.counters.nodeOutsideFrame).toBe(2);
    expect(bothReport.advisories.find(item => item.metric === 'nodeOutsideFrame')?.elements).toEqual([
      ['gw-1', 'edge'],
      ['leaf-1', 'zone'],
    ]);
  });
});

describe('scene counter semantics and exclusions', () => {
  it('excludes own end nodes, group titles, link labels, descriptions, stubs, removed links and mesh-bus members', () => {
    const model = empty();
    node(model, 'a', { x: 0, y: 0, width: 100, height: 60 }, 0);
    node(model, 'b', { x: 200, y: 0, width: 100, height: 60 }, 0);
    // Add own node names and own pills that straddle the node face without touching the name text box.
    model.labels.push(
      { id: 'node:"a":node', owner: { kind: 'node', id: 'a' }, layer: 'routed', role: 'node', text: 'A', bounds: { x: 40, y: 24, width: 20, height: 12 } },
      { id: 'node:"b":node', owner: { kind: 'node', id: 'b' }, layer: 'routed', role: 'node', text: 'B', bounds: { x: 240, y: 24, width: 20, height: 12 } },
      // Group title, link label and node description sitting directly on the link line: never counted in counters 1-3.
      { id: 'group:g-a', owner: { kind: 'group', id: 'g-a' }, layer: 'routed', role: 'group', text: 'Group A', bounds: { x: 120, y: 20, width: 50, height: 20 } },
      { id: 'link:ab', owner: { kind: 'link', id: 'ab' }, layer: 'routed', role: 'link', text: '10G', bounds: { x: 130, y: 24, width: 30, height: 12 } },
      { id: 'node:"a":description', owner: { kind: 'node', id: 'a' }, layer: 'routed', role: 'description', text: 'desc', bounds: { x: 92, y: 24, width: 10, height: 12 } },
    );
    link(model, 'ab', 'a', 'b', [{ x: 100, y: 30 }, { x: 200, y: 30 }], ['right', 'left']);
    // Attach pills on both endpoints of `ab` straddling the node edges; the link touches its own end pills and never counts.
    const portA = model.nodes.a!.ports[0]!;
    const portB = model.nodes.b!.ports[0]!;
    const pillA = placePortPill(model.nodes.a!.bounds!, 'right', 30, { width: 24, height: 12 });
    const pillB = placePortPill(model.nodes.b!.bounds!, 'left', 30, { width: 24, height: 12 });
    portA.pill = { size: pillA.size, bounds: pillA.bounds, textRotation: pillA.textRotation, radius: pillA.radius, owner: { kind: 'node', id: 'a' }, layer: 'routed' };
    portB.pill = { size: pillB.size, bounds: pillB.bounds, textRotation: pillB.textRotation, radius: pillB.radius, owner: { kind: 'node', id: 'b' }, layer: 'routed' };

    // Add a third node `c` whose name and pill are crossed only by a mesh-bus member and a removed link.
    node(model, 'c', { x: 100, y: 120, width: 100, height: 60 }, 1);
    model.labels.push({ id: 'node:"c":node', owner: { kind: 'node', id: 'c' }, layer: 'routed', role: 'node', text: 'C', bounds: { x: 140, y: 144, width: 20, height: 12 } });
    const pillC = placePortPill(model.nodes.c!.bounds!, 'top', 50, { width: 24, height: 12 });
    model.nodes.c!.ports.push({
      ref: { node: 'c', name: 'eth0', ordinal: 1 }, side: 'top', anchor: pillC.anchor,
      owner: { kind: 'node', id: 'c' }, layer: 'routed',
      pill: { size: pillC.size, bounds: pillC.bounds, textRotation: pillC.textRotation, radius: pillC.radius, owner: { kind: 'node', id: 'c' }, layer: 'routed' },
    });
    // Mesh-bus member link whose undrawn path crosses c's pill and name: must not be counted.
    link(model, 'bus-member', 'a', 'b', [{ x: 100, y: 45 }, { x: 150, y: 120 }, { x: 150, y: 150 }, { x: 200, y: 45 }], ['right', 'left']);
    const busLink = model.links.find(item => item.id === 'bus-member')!;
    busLink.layer = 'overlay';
    busLink.path!.layer = 'overlay';
    busLink.meshBus = 'bus-1';
    // Removed link: must not be counted.
    model.links.push({
      id: 'removed-link', sourceIndex: model.links.length, owner: { kind: 'link', id: 'removed-link' },
      from: portA.ref, to: portB.ref, family: 'routed', layer: 'routed', technique: 'orthogonal', removed: true,
    });

    const snapshot = score(model).snapshot;
    expect(snapshot.counters.linkOverForeignPill).toBe(0);
    expect(snapshot.counters.linkOverForeignName).toBe(0);
    expect(snapshot.counters.pillOverNodeName).toBe(0);
    expect(snapshot.counters.pillOverPill).toBe(0);
    expect(snapshot.counters.nodeOutsideFrame).toBe(0);
  });

  it('does not count edge-touching pills as pillOverPill and does not alter passed or Q', () => {
    const model = empty();
    node(model, 'a', { x: 0, y: 0, width: 100, height: 80 }, 0);
    const p1 = placePortPill(model.nodes.a!.bounds!, 'bottom', 30, { width: 20, height: 12 });
    // Adjacent pill touching p1's right edge exactly (30 + 6 = 36, 42 - 6 = 36): 0 px overlap.
    const p2 = placePortPill(model.nodes.a!.bounds!, 'bottom', 42, { width: 20, height: 12 });
    model.nodes.a!.ports.push(
      { ref: { node: 'a', name: 'p1', ordinal: 1 }, side: 'bottom', anchor: p1.anchor, owner: { kind: 'node', id: 'a' }, layer: 'routed', pill: { size: p1.size, bounds: p1.bounds, textRotation: p1.textRotation, radius: p1.radius, owner: { kind: 'node', id: 'a' }, layer: 'routed' } },
      { ref: { node: 'a', name: 'p2', ordinal: 1 }, side: 'bottom', anchor: p2.anchor, owner: { kind: 'node', id: 'a' }, layer: 'routed', pill: { size: p2.size, bounds: p2.bounds, textRotation: p2.textRotation, radius: p2.radius, owner: { kind: 'node', id: 'a' }, layer: 'routed' } },
    );
    const before = score(model).snapshot;
    expect(before.passed).toBe(true);
    expect(before.counters.pillOverPill).toBe(0);

    // Add an overlay link crossing a foreign pill: counter increases, while `passed` and `Q` stay identical.
    node(model, 'b', { x: 200, y: 0, width: 100, height: 80 }, 0);
    node(model, 'c', { x: 400, y: 0, width: 100, height: 80 }, 0);
    const clean = score(model).snapshot;
    const withOverlay = structuredClone(model);
    const pb = placePortPill(withOverlay.nodes.b!.bounds!, 'top', 50, { width: 20, height: 12 });
    withOverlay.nodes.b!.ports.push({
      ref: { node: 'b', name: 'eth0', ordinal: 1 }, side: 'top', anchor: pb.anchor, owner: { kind: 'node', id: 'b' }, layer: 'routed',
      pill: { size: pb.size, bounds: pb.bounds, textRotation: pb.textRotation, radius: pb.radius, owner: { kind: 'node', id: 'b' }, layer: 'routed' },
    });
    withOverlay.labels.push({ id: 'node:"b":node', owner: { kind: 'node', id: 'b' }, layer: 'routed', role: 'node', text: 'B', bounds: { x: 240, y: 34, width: 20, height: 12 } });
    // Overlay link from a to c passing through b's top pill AND b's name (multi-segment path hitting the same pill twice counts once).
    link(withOverlay, 'ov', 'a', 'c', [{ x: 100, y: 0 }, { x: 250, y: 0 }, { x: 250, y: 40 }, { x: 400, y: 40 }], ['right', 'left']);
    const ov = withOverlay.links.at(-1)!;
    ov.layer = 'overlay';
    ov.family = 'overlay';
    ov.technique = 'overlay';
    ov.path!.layer = 'overlay';
    const after = score(withOverlay).snapshot;
    expect(after.counters.linkOverForeignPill).toBe(1);
    expect(after.counters.linkOverForeignName).toBe(1);
    expect(after.passed).toBe(clean.passed);
    expect(after.Q).toBe(clean.Q);
  });
});
