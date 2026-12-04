import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { LayoutModel } from '../../src/model/layout.js';
import { layout, parse, score } from '../../src/index.js';
import { bands, bars, bundles, centre, flanks, lanes, linkLabels, produceLinkLabels, resolve, restoreLayoutModel, route, rows,
  serializeLayoutModel, sidesOne, sidesTwo, sizeNodes, skeleton } from '../../src/internal.js';
import { pathBends } from '../../src/layout/objective.js';
import { farEndOwner } from '../../src/layout/far-end-order.js';
import { refused } from '../../src/layout/course-measure.js';
import { describedLink } from '../../src/layout/run-label-box.js';
import { labelRoomHolds } from '../../src/layout/bands.js';
import { findPort } from '../../src/layout/row-paths.js';
import { laneFaceOrder } from '../../src/layout/turn-order.js';
import { belowClearance, bottom, right, visibleClearance } from '../../src/geometry/planar.js';
import { areaBounds, areaOverlap } from '../../src/geometry/oriented.js';
import { labelArea, paintedWires } from '../../src/score/model.js';
import { overlayCrossingPairs } from '../../src/layout/read/crossings.js';
import { linkStrokeWidth, GROUP_LABEL_LINK_CLEARANCE } from '../../src/theme/geometry.js';
import { firstDifference, comparable, reversed } from '../../scripts/r3-lib.mjs';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const twins = (name: string) => [fixture(name), fixture(name + '-reversed')];
const oneLine = (yaml: string) => yaml.replace(/lines: [23]/, 'lines: 1');
const withoutLabels = (yaml: string) => yaml.replace(/(route: orthogonal), label: [^}]+/g, '$1');
const lay = (yaml: string) => layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const topTitle = 'a-title-stands-on-a-span-free-of-stems';
const haloTitle = 'a-title-with-no-free-span-takes-its-halo';
const outside = 'a-label-of-a-far-line-link-stands-outside-the-row';
const shortOutside = 'a-far-line-link-too-short-outside-the-row';

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, next]) => [key, sorted(next)]));
}
const save = (model: LayoutModel) => JSON.stringify(sorted(JSON.parse(serializeLayoutModel(model))));
const projection = (model: LayoutModel) => comparable({ serializeLayoutModel }, model);

function kept(model: LayoutModel) {
  expect(model.rowWraps?.[0]?.lines).toBe(2);
  expect(model.rowWraps?.[0]?.stems).toHaveLength(4);
  expect(Object.entries(score(model).snapshot.gates).filter(([, gate]) => !gate.passed)).toEqual([]);
  return model.rowWraps![0]!;
}

function quality(model: LayoutModel) {
  return {
    bends: model.links.reduce((sum, link) => sum + (pathBends(link) ?? 0), 0),
    crossings: score(model).snapshot.metrics.crossings.count,
    omitted: model.labels.filter(label => label.role === 'link' && label.omitted).length,
    shortened: model.diagnostics.filter(note => note.code === 'LINK_LABEL_SHORTENED').length,
  };
}

it.each([[topTitle, false], [haloTitle, true]] as const)('%s', async (name, halo) => {
  for (const yaml of twins(name)) {
    const model = await lay(yaml), flat = await lay(oneLine(yaml));
    const wrap = kept(model);
    expect(quality(model)).toEqual(quality(flat));
    const title = model.labels.find(label => label.id === 'label:group:shelf')!;
    expect(title.yield).toBe(halo ? 'halo' : undefined);
    const crossings = model.links.filter(link => {
      const x = link.path!.segments[0]!.from.x, box = title.bounds!;
      const distance = Math.max(box.x - x, x - right(box), 0);
      return belowClearance(visibleClearance(distance, linkStrokeWidth(link) / 2), GROUP_LABEL_LINK_CLEARANCE);
    }).map(link => link.id).sort();
    expect(title.crossedBy).toEqual(crossings);
    expect(wrap.stems.every(stem => crossings.includes(stem.link))).toBe(halo);
    expect(restoreLayoutModel(save(model)).labels).toEqual(model.labels);
  }
});

it.each([outside, shortOutside])('%s', async name => {
  for (const yaml of twins(name)) {
    const early = resolve(parse(yaml));
    expect(early.wrapRequests?.[0]?.state).toBe('wrap');
    expect(restoreLayoutModel(save(early)).wrapRequests).toEqual(early.wrapRequests);
    const model = await lay(yaml), flat = await lay(oneLine(yaml));
    const wrap = kept(model), box = model.groups.shelf!.bounds!;
    const labels = model.labels.filter(label => label.role === 'link');
    expect(labels).toHaveLength(name === outside ? 4 : 2);
    const farLabels = labels.filter(label => wrap.stems.some(stem => label.owner.kind === 'link' && stem.link === label.owner.id));
    expect(farLabels).toHaveLength(name === outside ? 2 : 1);
    expect(quality(model)).toEqual(quality(flat));
    for (const label of farLabels) {
      const stem = wrap.stems.find(item => label.owner.kind === 'link' && item.link === label.owner.id)!;
      const link = model.links.find(item => item.id === stem.link)!;
      expect(link.path?.segments).toHaveLength(1);
      expect(pathBends(link)).toBe(0);
      expect(label.support).toEqual({ kind: 'link-segment', link: link.id, segment: 0 });
      expect(label.textRotation).toBe(-90);
      expect(label.text).toBe(model.document.links[link.sourceIndex]!.label);
      const area = labelArea(label), bounds = areaBounds(area);
      if (stem.side === 'top') expect(bottom(bounds)).toBeLessThan(box.y);
      else expect(bounds.y).toBeGreaterThan(bottom(box));
      expect(model.labels.some(other => other !== label && other.bounds && areaOverlap(area, labelArea(other)))).toBe(false);
    }
    const saved = restoreLayoutModel(save(model));
    expect(saved.labels).toEqual(model.labels);
    expect(saved.rowWraps).toEqual(model.rowWraps);
    expect(firstDifference(projection(model), projection(await lay(reversed(yaml, 'links'))))).toBeUndefined();
    const groupReversed = await lay(reversed(yaml, 'groups'));
    // Numbered layout link IDs can change with group order. Compare the drawn label by its resolved attachment.
    const drawnLabels = (result: LayoutModel) => result.labels.flatMap(label => {
      if (label.role !== 'link' || label.owner.kind !== 'link') return [];
      const id = label.owner.id, link = result.links.find(item => item.id === id)!;
      return [{ attachments: link.attachments, text: label.text, bounds: label.bounds, rotation: label.textRotation }];
    }).sort((a, b) => a.text.localeCompare(b.text));
    expect(drawnLabels(groupReversed)).toEqual(drawnLabels(model));
    // Move the bar declarations after the leaves without reversing either authored row.
    const bars = [...yaml.matchAll(/^ {2}beam[01]:[^\n]*\n/gm)].map(match => match[0]);
    const swapped = yaml.replace(/^ {2}beam[01]:[^\n]*\n/gm, '').replace('links:\n', bars.join('') + 'links:\n');
    expect(firstDifference(projection(model), projection(await lay(swapped)))).toBeUndefined();
    if (name === shortOutside) {
      const noLabel = await lay(withoutLabels(yaml));
      kept(noLabel);
      expect(model.canvas!.height).toBeGreaterThan(noLabel.canvas!.height);
    }
  }
});

it('a short exterior interval never borrows length inside the row in stage 9', async () => {
  const yaml = fixture(shortOutside);
  const draft = structuredClone(await lay(withoutLabels(yaml)));
  const wrap = kept(draft);
  const link = draft.links.find(item => item.id === wrap.stems[0]!.link)!;
  // Use the short gap before the authored label solve, without letting this unit probe change it.
  const source = draft.document.links[link.sourceIndex]!;
  source.label = 'Aster feed circuit with the reserved span beside the lower shelf';
  draft.labels = draft.labels.filter(label => label.role !== 'legend');
  delete draft.legend;
  produceLinkLabels(draft);
  const label = draft.labels.find(item => item.role === 'link')!;
  expect(label.text === source.label && !label.omitted).toBe(false);
  if (!label.omitted) expect(areaBounds(labelArea(label)).y).toBeGreaterThan(bottom(draft.groups.shelf!.bounds!));
});


it('the late stage-9 probe cannot place Aster inside the row when the group gap was not grown', async () => {
  const draft = structuredClone(await lay(withoutLabels(fixture(outside))));
  const wrap = kept(draft);
  const link = draft.links.find(item => item.attachments?.from.node === 'beam0' && item.attachments?.to.node === 'leaf1')!;
  expect(wrap.stems.some(stem => stem.link === link.id)).toBe(true);
  draft.document.links[link.sourceIndex]!.label = 'Aster feed';
  draft.labels = draft.labels.filter(label => label.role !== 'legend');
  delete draft.legend;
  produceLinkLabels(draft);
  const label = draft.labels.find(item => item.owner.kind === 'link' && item.owner.id === link.id)!;
  expect(label.text).not.toBe('Aster feed');
  expect(label.tooltip).toBe('Aster feed');
  expect(label.support).toEqual({ kind: 'link-segment', link: link.id, segment: 0 });
  expect(bottom(areaBounds(labelArea(label)))).toBeLessThan(draft.groups.shelf!.bounds!.y);
});

it('each returned stage of a labelled wrap restores and the far-line edge takes no hint, course or second order', async () => {
  const parsed = parse(fixture(outside));
  const recall = (model: LayoutModel) => {
    const restored = restoreLayoutModel(save(model));
    expect(restored.stage).toBe(model.stage);
    expect(restored.links).toEqual(model.links);
    expect(restored.wrapRequests).toEqual(model.wrapRequests);
    expect(restored.rowWraps).toEqual(model.rowWraps);
    expect(restored.labels).toEqual(model.labels);
  };
  const resolved = resolve(parsed), sides = sidesOne(resolved), sized = sizeNodes(sides);
  for (const early of [resolved, sides, sized]) recall(early);
  await skeleton(sized, { createAttempt });
  recall(sized);
  let model = sidesTwo(sized);
  recall(model);
  for (const step of [rows, lanes, flanks, centre, bars, bundles, bands]) {
    model = step(model);
    recall(model);
  }
  model = await route(model, { createAttempt: createAvoidAttempt });
  recall(model);
  model = linkLabels(model);
  recall(model);
  const stamp = kept(model).stems[0]!, link = model.links.find(item => item.id === stamp.link)!;
  const ref = link.attachments!.to;
  expect(farEndOwner(model, ref.node, stamp.side)).toBe('wrap');
  expect(laneFaceOrder(model, ref.node, stamp.side)).toBeUndefined();
  expect(refused(model, link)).toBe(true);
  expect(model.nodes[ref.node]!.ports.some(port => port.sideHint || port.courseHint)).toBe(false);
  const forged = structuredClone(model);
  const label = forged.labels.find(item => item.role === 'link' && item.owner.kind === 'link' && item.owner.id === link.id)!;
  label.bounds!.y = forged.groups.shelf!.bounds!.y + 10;
  expect(() => restoreLayoutModel(save(forged))).toThrow(/Link labels contradict/);
});

it('the room choice can keep its improvement without moving a labelled wrap member', async () => {
  for (const [at, yaml] of twins('a-labelled-wrap-keeps-its-ports-in-the-room-choice').entries()) {
    const model = await lay(yaml), flat = await lay(oneLine(yaml));
    if (at === 0) {
      expect(model.chordRoom?.choice?.groups).toContain('access');
      expect(model.diagnostics.some(note => note.code === 'CHORD_ROOM_TAKEN')).toBe(true);
    }
    expect(quality(model)).toEqual(quality(flat));
    const crossings = (draw: LayoutModel) => overlayCrossingPairs(paintedWires(draw).filter(wire => wire.layer === 'overlay').map(wire => wire.segments));
    expect(crossings(model)).toBe(crossings(flat));
    const wrap = model.rowWraps?.find(item => item.group === 'shelf');
    expect(wrap?.lines).toBe(2);
    expect(wrap?.stems).toHaveLength(2);
    for (const stamp of wrap!.stems) {
      const link = model.links.find(item => stamp.link === item.id)!;
      expect(pathBends(link)).toBe(0);
      expect(refused(model, link)).toBe(true);
      expect(farEndOwner(model, stamp.node, stamp.side)).toBe('wrap');
      expect(model.nodes[stamp.node]!.ports.some(port => port.sideHint || port.courseHint)).toBe(false);
    }
    const label = model.labels.find(item => item.role === 'link' && item.owner.kind === 'link'
      && wrap!.stems.some(stamp => item.owner.kind === 'link' && stamp.link === item.owner.id))!;
    expect(label.omitted).toBeUndefined();
    expect(bottom(areaBounds(labelArea(label)))).toBeLessThan(model.groups.shelf!.bounds!.y);
    expect(restoreLayoutModel(save(model)).rowWraps).toEqual(model.rowWraps);
  }
});

const bundled = 'a-label-of-a-far-line-bundle-member-stands-outside-the-row';
const withoutBundleLabels = (yaml: string) => yaml.replace(/, \{label: [^}]+\}/g, '');
const leafEnd = (model: LayoutModel, link: LayoutModel['links'][number]) =>
  link.attachments!.from.node.startsWith('leaf') ? link.attachments!.from : link.attachments!.to;

it('a far-line member of a wrapped bundle gets its exterior label room at 7f', async () => {
  for (const yaml of twins(bundled)) {
    const model = await lay(yaml), flat = await lay(oneLine(yaml)), bare = await lay(withoutBundleLabels(yaml));
    const wrap = kept(model), box = model.groups.shelf!.bounds!, bar = model.groups.crown!.bounds!;
    expect(model.bundles.length).toBe(4);
    // Rule 2 of ADR-0014 holds for the one-line control: no bundle member asks for room there.
    expect(flat.rowWraps).toBeUndefined();
    expect(flat.links.filter(link => link.bundle !== undefined && describedLink(flat, link))).toEqual([]);
    const far = new Set(wrap.stems.map(stem => stem.link));
    const labelled = model.links.filter(link => link.bundle !== undefined && model.document.links[link.sourceIndex]!.label);
    for (const link of labelled) expect(describedLink(model, link)).toBe(far.has(link.id));
    const farLabelled = labelled.filter(link => far.has(link.id));
    expect(farLabelled.length).toBeGreaterThan(0);
    expect(labelled.length).toBeGreaterThan(farLabelled.length);
    // The gap below the row grew for the label: the bare wrap is the same row without the text.
    kept(bare);
    expect(bar.y - bottom(box)).toBeGreaterThan(bare.groups.crown!.bounds!.y - bottom(bare.groups.shelf!.bounds!));
    expect(quality(model)).toEqual(quality(flat));
    expect(quality(model)).toMatchObject({ omitted: 0, shortened: 0 });
    for (const link of farLabelled) {
      const label = model.labels.find(item => item.owner.kind === 'link' && item.owner.id === link.id)!;
      expect(label.text).toBe(model.document.links[link.sourceIndex]!.label);
      expect(label.support).toEqual({ kind: 'link-segment', link: link.id, segment: 0 });
      expect(link.path?.segments).toHaveLength(1);
      expect(pathBends(link)).toBe(0);
      const bounds = areaBounds(labelArea(label));
      expect(bounds.y).toBeGreaterThan(bottom(box));
      expect(bottom(bounds)).toBeLessThan(bar.y);
      expect(findPort(model, leafEnd(model, link))!.sideHint).toBeUndefined();
      expect(refused(model, link)).toBe(true);
    }
    expect(labelRoomHolds(model)).toBe(true);
    const saved = restoreLayoutModel(save(model));
    expect(saved.labels).toEqual(model.labels);
    expect(saved.rowWraps).toEqual(model.rowWraps);
    expect(firstDifference(projection(model), projection(await lay(reversed(yaml, 'links'))))).toBeUndefined();
    // Move the bar declaration after the leaves without reversing the authored row.
    const amber = yaml.match(/^ {2}amber:[^\n]*\n/m)![0];
    const moved = yaml.replace(amber, '').replace('links:\n', amber + 'links:\n');
    expect(firstDifference(projection(model), projection(await lay(moved)))).toBeUndefined();
  }
});

it('the label room check reads a far-line bundle member, at 7f and on restore', async () => {
  const yaml = fixture(bundled), labelled = resolve(parse(yaml));
  let model = sidesTwo(await (async () => {
    const sized = sizeNodes(sidesOne(resolve(parse(withoutBundleLabels(yaml)))));
    await skeleton(sized, { createAttempt });
    return sized;
  })());
  for (const step of [rows, lanes, flanks, centre, bars, bundles, bands]) model = step(model);
  kept(model);
  expect(labelRoomHolds(model)).toBe(true);
  // Give the bare 7f model the authored labels: its gap below the row is short for them.
  const forged = structuredClone(model);
  forged.document.links = labelled.document.links;
  const member = forged.links.find(link => link.bundle !== undefined && model.rowWraps![0]!.stems.some(stem => stem.link === link.id)
    && forged.document.links[link.sourceIndex]!.label)!;
  expect(describedLink(forged, member)).toBe(true);
  expect(labelRoomHolds(forged)).toBe(false);
  expect(() => restoreLayoutModel(save(forged))).toThrow(/shorter than the run its label reserved: link-1 needs [0-9.]+ px along its tier gap window/);
});

it('a label keeps the other wrap decisions and their owners', () => {
  const label = (yaml: string) => yaml.replace(/^( {2}- \[[^\]\n{]*?)(\]|, \{ ?)/gm, (_, head: string, tail: string) =>
    tail === ']' ? head + ', {label: Tag}]' : head + ', {label: Tag, ');
  const duo = (yaml: string) => yaml.replace('links:', 'duos: {twain: {nodes: [leaf0, leaf1]}}\nlinks:');
  const cases: [string, (yaml: string) => string, string][] = [
    ['a-wrap-with-overlay-over-bodies-off', yaml => yaml, 'overlay-option-off'],
    ['a-wrap-with-a-shared-port', yaml => yaml, 'shared-port'],
  ];
  for (const [name, edit, reason] of cases) {
    const plain = resolve(parse(edit(fixture(name)))), text = label(edit(fixture(name)));
    expect(text).toContain('label: Tag');
    const model = resolve(parse(text));
    expect(model.links.some(link => model.document.links[link.sourceIndex]!.label === 'Tag')).toBe(true);
    expect(plain.wrapRequests?.[0]).toMatchObject({ state: 'declined', reason });
    expect(model.wrapRequests).toEqual(plain.wrapRequests);
  }
  for (const source of [duo(fixture('named-ports-widen-the-line-gap')), fixture('a-bundle-to-a-plain-hub-keeps-one-line')]) {
    const request = resolve(parse(source)).wrapRequests;
    expect(request?.[0]).toMatchObject({ state: 'wrap' });
    expect(resolve(parse(label(source))).wrapRequests).toEqual(request);
  }
  // The label alone no longer declines: the old unbuilt-label fixture wraps.
  expect(resolve(parse(fixture('a-wrap-with-a-link-label'))).wrapRequests?.[0]).toMatchObject({ state: 'wrap' });
});

it('each returned stage of a labelled wrapped bundle restores from a sorted save', async () => {
  const recall = (model: LayoutModel) => {
    const restored = restoreLayoutModel(save(model));
    expect(restored.stage).toBe(model.stage);
    expect(restored.links).toEqual(model.links);
    expect(restored.bundles).toEqual(model.bundles);
    expect(restored.rowWraps).toEqual(model.rowWraps);
    expect(restored.labels).toEqual(model.labels);
  };
  const resolved = resolve(parse(fixture(bundled))), sides = sidesOne(resolved), sized = sizeNodes(sides);
  for (const early of [resolved, sides, sized]) recall(early);
  await skeleton(sized, { createAttempt });
  recall(sized);
  let model = sidesTwo(sized);
  recall(model);
  for (const step of [rows, lanes, flanks, centre, bars, bundles, bands]) {
    model = step(model);
    recall(model);
  }
  model = await route(model, { createAttempt: createAvoidAttempt });
  recall(model);
  model = linkLabels(model);
  recall(model);
  expect(model.labels.filter(label => label.role === 'link' && !label.omitted)).toHaveLength(4);
});
