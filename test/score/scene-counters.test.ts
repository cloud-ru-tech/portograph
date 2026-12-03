import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { drawio, layout, parse, render, score } from '../../src/index.js';
import type { LayoutModel } from '../../src/index.js';
import { placePortPill } from '../../src/geometry/index.js';
import { reversed } from '../../scripts/r3-lib.mjs';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { empty, link, node } from './fixtures.js';
import { wireOverName } from '../../src/score/scene.js';
import { EPS } from '../../src/geometry/planar.js';
import { labelArea } from '../../src/score/model.js';

const run = (yaml: string): Promise<LayoutModel> =>
  layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });

const fixture = (name: string): string =>
  readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');

/**
 * A copy with the name of `nodeId` moved out of its body, just left of it, onto the level run of the chord between `from` and `to`: a
 * crossing in open space (owner ruling, field ticket 28: an overlay under the body that carries the name is hidden there).
 */
function nameInOpenSpace(model: LayoutModel, nodeId = 'transit', from = 'edge-a', to = 'edge-c'): LayoutModel {
  const open = structuredClone(model), name = open.labels.find(label => label.role === 'node' && label.owner.kind === 'node' && label.owner.id === nodeId)!;
  const body = open.nodes[nodeId]!.bounds!;
  const chord = open.links.find(item => item.attachments?.from.node === from && item.attachments.to.node === to);
  const level = chord?.path?.segments.find(segment => Math.abs(segment.to.y - segment.from.y) <= EPS
    && Math.min(segment.from.x, segment.to.x) < body.x && Math.max(segment.from.x, segment.to.x) > body.x);
  // Hidden or zero-width chords have no visible run: the name then stands where the chord would be.
  const y = level?.from.y ?? body.y + body.height / 2;
  name.bounds = { ...name.bounds!, x: body.x - name.bounds!.width - 2, y: y - name.bounds!.height / 2 };
  return open;
}

const fiveCounts = (model: LayoutModel): [number, number, number, number, number] => {
  const c = score(model).snapshot.counters;
  return [c.linkOverForeignPill, c.linkOverForeignName, c.pillOverNodeName, c.pillOverPill, c.nodeOutsideFrame];
};

describe('scene counters on synthetic fixtures (field-2026-12 ticket 08)', () => {
  it('counts linkOverForeignPill on scene-counter-link-over-foreign-pill', async () => {
    const clean = await run(fixture('scene-counter-link-over-foreign-pill'));
    const cleanReport = score(clean).snapshot;
    expect(cleanReport.passed).toBe(true);
    expect(cleanReport.counters.removedLinks).toBe(0);
    expect(fiveCounts(clean)).toEqual([0, 0, 0, 0, 0]);

    // Put the overlay link on its straight face-to-face chord across transit's top port pill (above transit's name).
    const straight = structuredClone(clean);
    const overlay = straight.links.find(item => item.layer === 'overlay')!;
    const from = overlay.path!.segments[0]!.from;
    const to = overlay.path!.segments.at(-1)!.to;
    overlay.path!.segments = [{ from: { ...from }, to: { ...to }, owner: { ...overlay.owner } }];
    const report = score(straight).snapshot;
    expect(report.passed).toBe(true);
    expect(report.Q).toBe(cleanReport.Q);
    expect(fiveCounts(straight)).toEqual([1, 0, 0, 0, 0]);
    expect(report.advisories.find(item => item.metric === 'linkOverForeignPill')).toEqual({
      metric: 'linkOverForeignPill',
      actual: 1,
      target: 0,
      relation: '<=',
      elements: [['edge-a->edge-c', 'transit.uplink-port-01#1']],
    });
    expect(report.advisories.some(item => item.metric === 'linkOverForeignName')).toBe(false);
  });

  it('counts no linkOverForeignName for an overlay chord under the body that carries the name (owner ruling, field ticket 28)', async () => {
    const model = await run(fixture('scene-counter-link-over-foreign-name'));
    const report = score(model).snapshot;
    expect(report.passed).toBe(true);
    expect(report.counters.removedLinks).toBe(0);
    // The chord crosses the name box of transit inside transit's body: the SVG masks it there, and the body paints over it.
    const chord = model.links.find(item => item.attachments?.from.node === 'edge-a' && item.attachments.to.node === 'edge-c')!, name = model.labels.find(label => label.role === 'node' && label.owner.kind === 'node' && label.owner.id === 'transit')!;
    expect(wireOverName(chord.path!.segments, 2, false, labelArea(name), undefined)).toBe(true);
    expect(fiveCounts(model)).toEqual([0, 0, 0, 0, 0]);
    expect(report.advisories.some(item => item.metric === 'linkOverForeignName')).toBe(false);

    // A name that stands in open space beside its body stays a defect: move transit's name onto the chord, left of the body.
    const open = nameInOpenSpace(model);
    expect(score(open).snapshot.counters.linkOverForeignName).toBe(1);
    expect(score(open).snapshot.advisories.find(item => item.metric === 'linkOverForeignName')?.elements).toEqual([['edge-a->edge-c', 'transit']]);

    // SVG masks the overlay under crossed node bodies; draw.io places the overlay layer above the diagram layer without a mask.
    // The counter follows the owner ruling for both outputs; draw.io hides the chord under the body from field ticket 55 on.
    const svg = render(model);
    expect(svg).toMatch(/<mask id="pg-overlay-mask[^"]*"/);
    expect(svg).toMatch(/mask="url\(#pg-overlay-mask[^"]*\)"/);
    const xml = drawio(model);
    expect(xml).toContain('pg-id="edge-a-&gt;edge-c"');
    const diagramLayer = xml.indexOf('value="Diagram"');
    const overlayLayer = xml.indexOf('value="Overlay"');
    expect(diagramLayer).toBeGreaterThan(-1);
    expect(overlayLayer).toBeGreaterThan(diagramLayer);
  });

  it('tests the painted stroke of an overlay against the part of the name outside its body (field ticket 28, re-check 2)', async () => {
    // A 24 px overlay runs behind transit: the name stands wholly inside its body, so the mask hides all paint over it.
    const wide = await run(fixture('scene-counter-link-over-foreign-name').replace('to: edge-c, class: sync', 'to: edge-c, weight: 16, class: sync'));
    const chord = wide.links.find(item => item.attachments?.from.node === 'edge-a' && item.attachments.to.node === 'edge-c')!;
    expect(chord.path!.strokeWidth).toBe(24);
    expect(score(wide).snapshot.counters.linkOverForeignName).toBe(0);
    // The same wire as a routed link is not masked: its stroke covers the name.
    const routed = structuredClone(wide), line = routed.links.find(item => item.id === chord.id)!;
    line.layer = line.path!.layer = 'routed';
    expect(score(routed).snapshot.counters.linkOverForeignName).toBe(1);

    // A 15 px overlay 0.25 px inside the top edge of transit, its name 0.25 px above the body: the centreline is under the body,
    // but the stroke outside the body reaches 7.25 px above it, across the name.
    const model = await run(fixture('scene-counter-link-over-foreign-name'));
    const edge = structuredClone(model), body = edge.nodes.transit!.bounds!;
    const name = edge.labels.find(label => label.role === 'node' && label.owner.kind === 'node' && label.owner.id === 'transit')!;
    const overlay = edge.links.find(item => item.id === chord.id)!;
    for (const segment of overlay.path!.segments) segment.from.y = segment.to.y = body.y + 0.25;
    overlay.path!.strokeWidth = 15;
    name.bounds = { ...name.bounds!, y: body.y - name.bounds!.height - 0.25 };
    expect(score(edge).snapshot.counters.linkOverForeignName).toBe(1);
    // A stroke 0.25 px inside the edge whose paint ends before the name stays hidden.
    overlay.path!.strokeWidth = 0.25;
    expect(score(edge).snapshot.counters.linkOverForeignName).toBe(0);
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

describe('stroke width, visibility, mesh buses, natural positives and advisory stability', () => {
  it('counts painted stroke width on the three-node bar sheet with a weight-10 link', async () => {
    const yaml = [
      'portograph: 2',
      'profile: network',
      'groups:',
      '  upper: { tier: 0, label: Upper }',
      '  bars: { tier: 1, shape: bar, label: Bars }',
      'nodes:',
      '  src: { group: upper, label: Src, ports: [{ name: a, side: bottom }, { name: b, side: bottom }] }',
      '  first: { group: bars, label: Transit, ports: [{ name: probe, side: top }] }',
      '  second: { group: bars, label: Second, ports: [{ name: target, side: top }, { name: shared, side: top }] }',
      'links:',
      '  - [src.a, first.probe]',
      '  - [src.a, second.shared]',
      '  - { id: link-3, from: src.b, to: second.target, weight: 10 }',
    ].join('\n');
    const model = await run(yaml);
    const report = score(model).snapshot;
    const advisory = report.advisories.find(item => item.metric === 'linkOverForeignName');
    expect(advisory?.elements).toContainEqual(['link-3', 'first']);
    expect(advisory?.elements).toContainEqual(['src:a->second:shared', 'first']);
  });

  it('counts a thick weight-5 overlay chord passing 1.93 px from a foreign pill (natural gate-clean sheet)', async () => {
    const yaml = [
      'portograph: 2',
      'profile: network',
      'layout:',
      '  overlayOverBodies: true',
      'css: ".link-line.sync { stroke-dasharray: none; }"',
      'groups:',
      '  upper: { tier: 0, label: Upper }',
      '  lower: { tier: 1, label: Lower }',
      'nodes:',
      '  edge-a: { group: upper, label: Edge A, size: { width: 60, height: 50 } }',
      '  transit: { group: upper, label: Transit, ports: [{ name: uplink-port-01, side: top }] }',
      '  edge-c: { group: upper, label: Edge C, size: { width: 60, height: 102 } }',
      '  leaf-a: { group: lower, label: Leaf A }',
      '  leaf-c: { group: lower, label: Leaf C }',
      'links:',
      '  - [edge-a, leaf-a]',
      '  - [transit, leaf-a]',
      '  - [transit, leaf-c]',
      '  - [edge-c, leaf-c]',
      '  - { id: chord, from: edge-a, to: edge-c, class: sync, weight: 5 }',
    ].join('\n');
    const model = await run(yaml);
    const report = score(model).snapshot;
    expect(report.passed).toBe(true);
    expect(report.counters.linkOverForeignPill).toBe(1);
    // The pill stands outside the body and stays a defect; the name lies under the body, where the overlay is masked.
    expect(report.counters.linkOverForeignName).toBe(0);
    expect(report.advisories.find(item => item.metric === 'linkOverForeignPill')?.elements).toEqual([
      ['chord', 'transit.uplink-port-01#1'],
    ]);
  });

  it('skips hidden overlays and zero-width strokes, matching SVG and draw.io visibility', async () => {
    const visibleYaml = fixture('scene-counter-link-over-foreign-name');
    const visibleModel = await run(visibleYaml);
    expect(score(nameInOpenSpace(visibleModel)).snapshot.counters.linkOverForeignName).toBe(1);
    expect(render(visibleModel)).toContain('class="link overlay');
    expect(drawio(visibleModel)).toContain('pg-id="edge-a-&gt;edge-c"');

    const hiddenModel = nameInOpenSpace(await run(`${visibleYaml}\noverlays:\n  sync: hidden\n`));
    expect(score(hiddenModel).snapshot.counters.linkOverForeignName).toBe(0);
    expect(score(hiddenModel).snapshot.advisories.some(item => item.metric === 'linkOverForeignName')).toBe(false);
    expect(render(hiddenModel)).not.toContain('class="link overlay');
    expect(drawio(hiddenModel)).not.toContain('pg-id="edge-a-&gt;edge-c"');

    const zeroWeightYaml = visibleYaml.replace('{ from: edge-a, to: edge-c, class: sync }', '{ from: edge-a, to: edge-c, class: sync, weight: 0 }');
    const zeroWeightModel = nameInOpenSpace(await run(zeroWeightYaml));
    expect(score(zeroWeightModel).snapshot.counters.linkOverForeignName).toBe(0);
  });

  it('counts drawn mesh-bus pieces attributed to bus:<id> and exempts member nodes', async () => {
    const clean = await run(fixture('a-foreign-node-stays-out-of-a-bus-row'));
    expect(score(clean).snapshot.counters.linkOverForeignName).toBe(0);
    expect(score(clean).snapshot.counters.linkOverForeignPill).toBe(0);

    const moved = structuredClone(clean);
    const bus = moved.meshBuses![0]!;
    const midX = (bus.bar!.from.x + bus.bar!.to.x) / 2;
    const midY = (bus.bar!.from.y + bus.bar!.to.y) / 2;
    const foreignNode = moved.nodes.f1!;
    const foreignLabel = moved.labels.find(item => item.role === 'node' && item.owner.kind === 'node' && item.owner.id === 'f1')!;
    const dx = midX - (foreignLabel.bounds!.x + foreignLabel.bounds!.width / 2);
    const dy = midY - (foreignLabel.bounds!.y + foreignLabel.bounds!.height / 2);
    // Only the name moves onto the bar, out of its body: a crossing in open space (owner ruling, field ticket 28).
    foreignLabel.bounds!.x += dx;
    foreignLabel.bounds!.y += dy;
    // Also place a pill on foreign node f1 touching the bus bar.
    const pill = placePortPill(foreignNode.bounds!, 'top', foreignNode.bounds!.width / 2, { width: 24, height: 12 });
    pill.bounds = { x: midX - 12, y: midY - 6, width: 24, height: 12 };
    foreignNode.ports.push({
      ref: { node: 'f1', name: 'eth0', ordinal: 1 }, side: 'top', anchor: pill.anchor,
      owner: { kind: 'node', id: 'f1' }, layer: 'routed',
      pill: { size: pill.size, bounds: pill.bounds, textRotation: pill.textRotation, radius: pill.radius, owner: { kind: 'node', id: 'f1' }, layer: 'routed' },
    });
    const movedReport = score(moved).snapshot;
    expect(movedReport.counters.linkOverForeignName).toBe(1);
    expect(movedReport.counters.linkOverForeignPill).toBe(1);
    expect(movedReport.advisories.find(item => item.metric === 'linkOverForeignName')?.elements).toEqual([[`bus:${bus.id}`, 'f1']]);
    expect(movedReport.advisories.find(item => item.metric === 'linkOverForeignPill')?.elements).toEqual([[`bus:${bus.id}`, 'f1.eth0#1']]);

    // Hiding the bus's overlay class hides the bus in renderers and clears its hits.
    const hiddenBus = structuredClone(moved);
    hiddenBus.document.overlays = { ...(hiddenBus.document.overlays ?? {}), [bus.class!]: 'hidden' };
    expect(score(hiddenBus).snapshot.counters.linkOverForeignName).toBe(0);
    expect(score(hiddenBus).snapshot.counters.linkOverForeignPill).toBe(0);

    // Moving a bus member's own name label onto its bus bar is exempt (member port is incident).
    const ownMember = structuredClone(clean);
    const memberId = bus.ports[0]!.node;
    const memberLabel = ownMember.labels.find(item => item.role === 'node' && item.owner.kind === 'node' && item.owner.id === memberId)!;
    memberLabel.bounds!.x = midX - memberLabel.bounds!.width / 2;
    memberLabel.bounds!.y = midY - memberLabel.bounds!.height / 2;
    expect(score(ownMember).snapshot.counters.linkOverForeignName).toBe(0);
  });

  it('namespaces mesh-bus advisory ids with bus: so a colliding authored link id stays distinct', async () => {
    const meshNodes = ['m1', 'm2', 'm3', 'm4', 'm5'];
    const meshLinks: string[] = [];
    for (let i = 0; i < meshNodes.length; i++) {
      for (let j = i + 1; j < meshNodes.length; j++) {
        meshLinks.push(`  - { from: ${meshNodes[i]}, to: ${meshNodes[j]}, class: sync }`);
      }
    }
    const yaml = [
      'portograph: 2',
      'profile: network',
      'layout:',
      '  overlayOverBodies: true',
      'groups:',
      '  upper: { tier: 0, label: Upper }',
      '  lower: { tier: 1, label: Lower }',
      '  mesh: { tier: 2, label: Mesh }',
      'nodes:',
      '  edge-a: { group: upper, label: Edge A }',
      '  transit: { group: upper, label: Transit }',
      '  edge-c: { group: upper, label: Edge C }',
      '  leaf-a: { group: lower, label: Leaf A }',
      '  leaf-b: { group: lower, label: Leaf B }',
      '  leaf-c: { group: lower, label: Leaf C }',
      ...meshNodes.map(id => `  ${id}: { group: mesh, label: ${id.toUpperCase()} }`),
      'links:',
      '  - [edge-a, leaf-a]',
      '  - [transit, leaf-b]',
      '  - [edge-c, leaf-c]',
      '  - { id: mesh-bus-1, from: edge-a, to: edge-c, class: sync }',
      ...meshLinks,
    ].join('\n');

    const laid = await run(yaml);
    expect(score(laid).snapshot.passed).toBe(true);
    // Under transit's body the chord is hidden; its name moved out onto the chord is crossed in open space.
    expect(score(laid).snapshot.counters.linkOverForeignName).toBe(0);
    const model = nameInOpenSpace(laid);
    const cleanReport = score(model).snapshot;
    expect(model.meshBuses?.some(bus => bus.id === 'mesh-bus-1')).toBe(true);
    expect(cleanReport.counters.linkOverForeignName).toBe(1);
    expect(cleanReport.advisories.find(item => item.metric === 'linkOverForeignName')?.elements).toEqual([
      ['mesh-bus-1', 'transit'],
    ]);

    // Move the bus bar across transit's name box on a clone: both wires hit transit, with distinct tuples.
    const both = structuredClone(model);
    const bus = both.meshBuses!.find(item => item.id === 'mesh-bus-1')!;
    const transitName = both.labels.find(item => item.role === 'node' && item.owner.kind === 'node' && item.owner.id === 'transit')!.bounds!;
    const midY = transitName.y + transitName.height / 2;
    bus.bar = { from: { x: transitName.x - 20, y: midY }, to: { x: transitName.x + transitName.width + 20, y: midY } };
    const bothReport = score(both).snapshot;
    expect(bothReport.counters.linkOverForeignName).toBe(2);
    expect(bothReport.advisories.find(item => item.metric === 'linkOverForeignName')?.elements).toEqual([
      ['bus:mesh-bus-1', 'transit'],
      ['mesh-bus-1', 'transit'],
    ]);
  });

  it('reproduces natural multi-counter positives on the three-node bar variant (long vs short port name)', async () => {
    const barSheet = (targetPort: string): string => [
      'portograph: 2',
      'profile: network',
      'groups:',
      '  upper: { tier: 0, label: Upper }',
      '  bars: { tier: 1, shape: bar, label: Bars }',
      'nodes:',
      '  src: { group: upper, label: Src, ports: [{ name: a, side: bottom }] }',
      '  first: { group: bars, label: Transit, ports: [{ name: probe, side: top }] }',
      `  second: { group: bars, label: Second, ports: [{ name: ${targetPort}, side: top }] }`,
      'links:',
      '  - [src.a, first.probe]',
      `  - [src.a, second.${targetPort}]`,
    ].join('\n');

    const longPort = 'long-port-name-'.repeat(7);
    expect(fiveCounts(await run(barSheet(longPort)))).toEqual([2, 1, 1, 1, 0]);
    expect(fiveCounts(await run(barSheet('target')))).toEqual([1, 1, 0, 0, 0]);
  });

  it('keeps advisory link id stable under node reversal when using linkIds(document)', async () => {
    const yaml = [
      'portograph: 2',
      'profile: network',
      'layout:',
      '  overlayOverBodies: true',
      'groups:',
      '  upper: { tier: 0, label: Upper }',
      '  lower: { tier: 1, label: Lower }',
      'nodes:',
      '  idle: { group: upper, label: Idle }',
      '  spare: { group: lower, label: Spare }',
      '  edge-a: { group: upper, label: Edge A }',
      '  transit: { group: upper, label: Transit }',
      '  edge-c: { group: upper, label: Edge C }',
      '  leaf-a: { group: lower, label: Leaf A }',
      '  leaf-b: { group: lower, label: Leaf B }',
      '  leaf-c: { group: lower, label: Leaf C }',
      'links:',
      '  - [idle, spare]',
      '  - [edge-a, leaf-a]',
      '  - [transit, leaf-b]',
      '  - [edge-c, leaf-c]',
      '  - { id: peer, from: edge-a, to: edge-c, class: sync }',
    ].join('\n');
    // The name of transit is moved out of its body onto the chord (owner ruling, field ticket 28).
    const written = score(nameInOpenSpace(await run(yaml))).snapshot;
    const rev = score(nameInOpenSpace(await run(reversed(yaml, 'nodes')))).snapshot;
    expect(written.advisories.find(item => item.metric === 'linkOverForeignName')?.elements).toEqual([['peer', 'transit']]);
    expect(rev.advisories.find(item => item.metric === 'linkOverForeignName')?.elements).toEqual([['peer', 'transit']]);
  });
});

describe('single-reason exclusions and counter invariants', () => {
  /** Base scene with link `ab` from `a` to `b` crossing foreign node `c`'s pill and name. */
  function crossingScene(): LayoutModel {
    const model = empty();
    node(model, 'a', { x: 0, y: 0, width: 80, height: 60 }, 0);
    node(model, 'b', { x: 300, y: 0, width: 80, height: 60 }, 0);
    node(model, 'c', { x: 140, y: 0, width: 100, height: 60 }, 0);
    model.labels.push({
      id: 'node:"c":node', owner: { kind: 'node', id: 'c' }, layer: 'routed', role: 'node', text: 'C',
      bounds: { x: 180, y: 24, width: 20, height: 12 },
    });
    const pillC = placePortPill(model.nodes.c!.bounds!, 'left', 30, { width: 24, height: 12 });
    model.nodes.c!.ports.push({
      ref: { node: 'c', name: 'eth0', ordinal: 1 }, side: 'left', anchor: pillC.anchor,
      owner: { kind: 'node', id: 'c' }, layer: 'routed',
      pill: { size: pillC.size, bounds: pillC.bounds, textRotation: pillC.textRotation, radius: pillC.radius, owner: { kind: 'node', id: 'c' }, layer: 'routed' },
    });
    link(model, 'ab', 'a', 'b', [{ x: 80, y: 30 }, { x: 300, y: 30 }], ['right', 'left']);
    return model;
  }

  it('excludes a real stub (toggling technique flips 0 to 1)', () => {
    const model = crossingScene();
    model.links[0]!.technique = 'stub';
    expect(score(model).snapshot.counters.linkOverForeignPill).toBe(0);
    expect(score(model).snapshot.counters.linkOverForeignName).toBe(0);

    model.links[0]!.technique = 'orthogonal';
    expect(score(model).snapshot.counters.linkOverForeignPill).toBe(1);
    expect(score(model).snapshot.counters.linkOverForeignName).toBe(1);
  });

  it('excludes a removed link even when it still carries a path (clearing removed flips 0 to 1)', () => {
    const model = crossingScene();
    model.links[0]!.removed = true;
    expect(score(model).snapshot.counters.linkOverForeignPill).toBe(0);
    expect(score(model).snapshot.counters.linkOverForeignName).toBe(0);

    delete model.links[0]!.removed;
    expect(score(model).snapshot.counters.linkOverForeignPill).toBe(1);
    expect(score(model).snapshot.counters.linkOverForeignName).toBe(1);
  });

  it('excludes a foreign node description (toggling role to node flips 0 to 1)', () => {
    const model = crossingScene();
    model.labels[0]!.role = 'description';
    expect(score(model).snapshot.counters.linkOverForeignName).toBe(0);

    model.labels[0]!.role = 'node';
    expect(score(model).snapshot.counters.linkOverForeignName).toBe(1);
  });

  it('excludes logical mesh-bus member paths (clearing meshBus flips 0 to 1)', () => {
    const model = crossingScene();
    model.links[0]!.layer = 'overlay';
    model.links[0]!.path!.layer = 'overlay';
    model.links[0]!.meshBus = 'bus-1';
    expect(score(model).snapshot.counters.linkOverForeignPill).toBe(0);
    expect(score(model).snapshot.counters.linkOverForeignName).toBe(0);

    delete model.links[0]!.meshBus;
    expect(score(model).snapshot.counters.linkOverForeignPill).toBe(1);
    // The overlay is hidden under c's body, where the name stands (owner ruling, field ticket 28); a name in open space counts.
    expect(score(model).snapshot.counters.linkOverForeignName).toBe(0);
    model.labels.find(item => item.id === 'node:"c":node')!.bounds = { x: 100, y: 24, width: 20, height: 12 };
    expect(score(model).snapshot.counters.linkOverForeignName).toBe(1);
  });

  it('excludes own end nodes, group titles and link labels, and keeps edge-touching pills at 0 without changing Q', () => {
    const model = empty();
    node(model, 'a', { x: 0, y: 0, width: 100, height: 80 }, 0);
    node(model, 'b', { x: 200, y: 0, width: 100, height: 80 }, 0);
    model.labels.push(
      { id: 'node:"a":node', owner: { kind: 'node', id: 'a' }, layer: 'routed', role: 'node', text: 'A', bounds: { x: 40, y: 34, width: 20, height: 12 } },
      { id: 'node:"b":node', owner: { kind: 'node', id: 'b' }, layer: 'routed', role: 'node', text: 'B', bounds: { x: 240, y: 34, width: 20, height: 12 } },
      { id: 'group:g-a', owner: { kind: 'group', id: 'g-a' }, layer: 'routed', role: 'group', text: 'Group A', bounds: { x: 120, y: 30, width: 50, height: 20 } },
      { id: 'link:ab', owner: { kind: 'link', id: 'ab' }, layer: 'routed', role: 'link', text: '10G', bounds: { x: 130, y: 34, width: 30, height: 12 } },
    );
    const p1 = placePortPill(model.nodes.a!.bounds!, 'bottom', 30, { width: 20, height: 12 });
    const p2 = placePortPill(model.nodes.a!.bounds!, 'bottom', 42, { width: 20, height: 12 });
    model.nodes.a!.ports.push(
      { ref: { node: 'a', name: 'p1', ordinal: 1 }, side: 'bottom', anchor: p1.anchor, owner: { kind: 'node', id: 'a' }, layer: 'routed', pill: { size: p1.size, bounds: p1.bounds, textRotation: p1.textRotation, radius: p1.radius, owner: { kind: 'node', id: 'a' }, layer: 'routed' } },
      { ref: { node: 'a', name: 'p2', ordinal: 1 }, side: 'bottom', anchor: p2.anchor, owner: { kind: 'node', id: 'a' }, layer: 'routed', pill: { size: p2.size, bounds: p2.bounds, textRotation: p2.textRotation, radius: p2.radius, owner: { kind: 'node', id: 'a' }, layer: 'routed' } },
    );
    link(model, 'ab', 'a', 'b', [{ x: 100, y: 40 }, { x: 200, y: 40 }], ['right', 'left']);
    const clean = score(model).snapshot;
    expect(fiveCounts(model)).toEqual([0, 0, 0, 0, 0]);
    expect(clean.counters.linkOverForeignName).toBe(0);

    // Adding an overlay link crossing a foreign node's pill and name leaves `passed` and `Q` unchanged.
    const base = empty();
    node(base, 'a', { x: 0, y: 0, width: 100, height: 80 }, 0);
    node(base, 'b', { x: 200, y: 0, width: 100, height: 80 }, 0);
    node(base, 'c', { x: 400, y: 0, width: 100, height: 80 }, 0);
    base.labels.push({ id: 'node:"b":node', owner: { kind: 'node', id: 'b' }, layer: 'routed', role: 'node', text: 'B', bounds: { x: 240, y: 34, width: 20, height: 12 } });
    const pb = placePortPill(base.nodes.b!.bounds!, 'top', 50, { width: 20, height: 12 });
    base.nodes.b!.ports.push({
      ref: { node: 'b', name: 'eth0', ordinal: 1 }, side: 'top', anchor: pb.anchor, owner: { kind: 'node', id: 'b' }, layer: 'routed',
      pill: { size: pb.size, bounds: pb.bounds, textRotation: pb.textRotation, radius: pb.radius, owner: { kind: 'node', id: 'b' }, layer: 'routed' },
    });
    const beforeOverlay = score(base).snapshot;
    expect(beforeOverlay.passed).toBe(true);
    const withOverlay = structuredClone(base);
    link(withOverlay, 'ov', 'a', 'c', [{ x: 100, y: 0 }, { x: 250, y: 0 }, { x: 250, y: 40 }, { x: 400, y: 40 }], ['right', 'left']);
    const ov = withOverlay.links.at(-1)!;
    ov.layer = 'overlay';
    ov.family = 'overlay';
    ov.technique = 'overlay';
    ov.path!.layer = 'overlay';
    const afterOverlay = score(withOverlay).snapshot;
    expect(afterOverlay.counters.linkOverForeignPill).toBe(1);
    // Hidden under b's body (owner ruling, field ticket 28); b's name moved into open space on the line counts.
    expect(afterOverlay.counters.linkOverForeignName).toBe(0);
    const openName = structuredClone(withOverlay);
    openName.labels.find(item => item.id === 'node:"b":node')!.bounds = { x: 320, y: 34, width: 20, height: 12 };
    expect(score(openName).snapshot.counters.linkOverForeignName).toBe(1);
    expect(afterOverlay.passed).toBe(true);
    expect(afterOverlay.Q).toBe(beforeOverlay.Q);
  });
});
