import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, serializeLayoutModel } from '../../src/index.js';
import { resolve, restoreLayoutModel, sidesOne } from '../../src/internal.js';
import { reversed } from '../../scripts/r3-lib.mjs';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const yaml = (name: string): string => readFileSync(new URL('../fixtures/row-wrap-review/' + name + '.yaml', import.meta.url), 'utf8');
const restore = (value: object) => restoreLayoutModel(JSON.stringify(value));
const row = `portograph: 2
layout: { autoArrange: false, moveBeforeGrow: false }
groups:
  upper: { tier: 0, lines: 1, shape: row }
  tray: { tier: 1, lines: 1, shape: row }
nodes:
  a: { group: tray, ports: [p, q] }
  b: { group: upper }
`;
const place = () => layout(parse(row), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted((value as Record<string, unknown>)[key])]));
}

it.each([
  ['aggregate', true], ['aggregate', false], ['bundle', true], ['bundle', false],
] as const)('restores a sorted early %s save (keyed: %s)', (kind, keyed) => {
  const input = yaml(kind);
  const model = resolve(parse(keyed ? input : input.replace('    lines: 2\n', '')));
  const saved = restoreLayoutModel(JSON.stringify(sorted(JSON.parse(serializeLayoutModel(model)))));
  expect(saved.groupLinks).toEqual(model.groupLinks);
  expect(saved.bundles).toEqual(model.bundles);
  expect(saved.links).toEqual(model.links);
  expect(saved.wrapRequests).toEqual(model.wrapRequests);
});

it.each(['aggregate', 'bundle'] as const)('does not replace explicit declaration order with a changed %s record', kind => {
  const model = resolve(parse(yaml(kind)));
  if (kind === 'aggregate') {
    model.document.groupOrder = Object.keys(model.document.groups);
    model.groupLinks[0]!.groups.reverse();
  } else {
    model.document.nodeOrder = Object.keys(model.document.nodes);
    model.bundles[0]!.nodes.reverse();
  }
  expect(() => restore(model)).toThrow(/Resolved semantics differ from document.*Record (group-link|bundle)-1/);
});

it('keeps the wrap owner when distinguishable parallel links keep their attachments', () => {
  const source = yaml('parallel');
  const twin = reversed(source, 'nodes');
  const models = [source, twin, reversed(source, 'links'), reversed(twin, 'links')].map(text => resolve(parse(text)));
  const attachments = (model: (typeof models)[number]) => Object.fromEntries(model.links.map(link => [link.layer, link.attachments]));
  for (const model of models) {
    expect(attachments(model)).toEqual(attachments(models[0]!));
    expect(model.wrapRequests).toEqual(models[0]!.wrapRequests);
    expect(model.wrapRequests?.[0]).toMatchObject({ reason: 'link-inside', owners: [{ kind: 'link', id: 'a:p->b:q@2' }] });
  }
});

it('resumes resolve with the declared order of the stored ports', () => {
  const model = resolve(parse(row));
  const ports = structuredClone(model);
  ports.nodes.a!.ports.reverse();
  const resumed = restore(ports);
  expect(resumed.nodes.a!.ports.map(port => port.ref.name)).toEqual(['p', 'q']);
  expect(sidesOne(resumed).nodes.a!.ports.map(port => [port.ref.name, port.side])).toEqual([['p', 'bottom'], ['q', 'right']]);
});

it('returns a reversed early request array in source order', () => {
  const model = resolve(parse(row));
  model.wrapRequests!.reverse();
  expect(restore(model).wrapRequests?.map(request => request.source)).toEqual(['tray', 'upper']);
});

it('returns both frozen request sets in source order after either or both arrays are reversed', async () => {
  const model = await place();
  for (const [top, frozen] of [[true, false], [false, true], [true, true]]) {
    const changed = structuredClone(model);
    if (top) changed.wrapRequests!.reverse();
    if (frozen) changed.freeze!.wrapRequests!.reverse();
    const restored = restore(changed);
    expect(restored.wrapRequests).toEqual(model.wrapRequests);
    expect(restored.freeze!.wrapRequests).toEqual(model.wrapRequests);
  }
});

it('names missing, duplicate and unexpected sources in either stored request set', async () => {
  const model = await place();
  for (const where of ['top', 'frozen', 'both']) {
    for (const kind of ['missing', 'duplicate', 'unexpected', 'absent']) {
      const changed = structuredClone(model);
      const arrays = [
        ...(where === 'frozen' ? [] : [changed.wrapRequests!]),
        ...(where === 'top' ? [] : [changed.freeze!.wrapRequests!]),
      ];
      for (const requests of arrays) {
        if (kind === 'duplicate') requests.push(requests[1]!);
        else if (kind === 'unexpected') requests[1]!.source = 'alien';
        else requests.pop();
      }
      if (kind === 'absent' && where !== 'frozen') delete changed.wrapRequests;
      if (kind === 'absent' && where !== 'top') delete changed.freeze!.wrapRequests;
      const source = kind === 'unexpected' ? 'alien' : kind === 'absent' ? 'tray' : 'upper';
      const word = kind === 'absent' ? 'missing' : kind;
      const reader = where === 'frozen' ? 'Frozen wrap requests changed' : 'Wrap requests differ from document';
      expect(() => restore(changed), where + ' ' + kind).toThrow(new RegExp(reader + '.*' + word + ' record ' + source, 'i'));
    }
  }
});
