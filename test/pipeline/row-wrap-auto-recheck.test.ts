import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, serializeLayoutModel, type LayoutModel } from '../../src/index.js';
import { sidesOne, sidesTwo, sizeNodes, skeleton } from '../../src/internal.js';
import { restoreLayoutModel } from '../../src/layout/mutation.js';
import type { WrapAutoChoice } from '../../src/model/layout.js';
import { resolve } from '../../src/resolve/index.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string) => readFileSync(new URL('../fixtures/row-wrap-auto-review/' + name + '.yaml', import.meta.url), 'utf8');
const golden = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const draw = (yaml: string) => layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const clone = (model: LayoutModel) => JSON.parse(serializeLayoutModel(model)) as LayoutModel;
const sorted = (model: LayoutModel) => JSON.stringify(model, (_key, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
const copies = (m: LayoutModel) => [m, ...(m.freeze === undefined ? [] : [m.freeze])];
const routed = 'an-auto-row-under-a-bar-keeps-its-drops';
const leaf = 'a-row-wraps-to-the-width-budget';

async function numericControl(yaml: string, lines: number) {
  return clone(await draw(yaml.replace(/("lines": |lines: )("?auto"?)/, (_match, key: string) => key + lines)));
}

async function editedCount(name: string, group: string, lines: number) {
  const yaml = golden(name), genuine = await draw(yaml), edited = await numericControl(yaml, lines);
  edited.document.groups[group]!.lines = 'auto';
  for (const copy of copies(edited)) {
    copy.wrapInput = structuredClone(genuine.wrapInput!);
    copy.wrapRequests![0]!.requested = 'auto';
    copy.wrapInput.auto!.choices![0]!.lines = lines;
  }
  return { genuine, edited };
}

async function stagesOf(genuine: LayoutModel): Promise<LayoutModel[]> {
  const r = resolve(genuine.document, { wraps: genuine.wrapInput! });
  const stages = [clone(r)];
  const a = sidesOne(r);
  stages.push(clone(a));
  const b = sizeNodes(a);
  stages.push(clone(b));
  const c = await skeleton(b, { createAttempt });
  stages.push(clone(c), clone(sidesTwo(c)));
  expect(stages.map(stage => stage.stage)).toEqual(['resolve', 'sides-one', 'size', 'skeleton', 'sides-two']);
  return stages;
}

async function rejectedAtEveryBoundary(genuine: LayoutModel, edited: LayoutModel, error: RegExp) {
  const saved = sorted(edited);
  expect(() => restoreFinalLayout(saved)).toThrow(error);
  expect(() => restoreLayoutModel(saved)).toThrow(error);
  expect(render(restoreFinalLayout(sorted(clone(genuine))))).toBe(render(genuine));
  for (const stage of await stagesOf(genuine)) {
    const honest = clone(stage);
    expect(restoreLayoutModel(sorted(honest)).stage).toBe(stage.stage);
    const bad = clone(stage);
    for (const copy of copies(bad)) {
      copy.wrapInput = structuredClone(edited.wrapInput!);
      copy.wrapRequests = structuredClone(edited.wrapRequests!);
    }
    expect(() => restoreLayoutModel(sorted(bad)), stage.stage).toThrow(error);
  }
}

it('does not skip a fitting count without a geometric stem refusal', async () => {
  const { genuine, edited } = await editedCount(routed, 'shelf', 3);
  for (const copy of copies(edited)) copy.wrapInput!.auto!.choices![0]!.probes[1] = {
    lines: 2, failure: { kind: 'stem-blocked', link: genuine.links[0]!.id, blocker: { kind: 'node', id: 'shelf04' } },
  };
  await rejectedAtEveryBoundary(genuine, edited, /probe 2.*refusal/);
});

function forgeNoGain(edited: LayoutModel, genuine: LayoutModel, source: string, group: string, edit: (choice: WrapAutoChoice) => void) {
  const input = structuredClone(genuine.wrapInput!), choice = input.auto!.choices![0]!;
  delete input.auto!.choices;
  choice.lines = 1;
  edit(choice);
  const text = source + ' chooses one line at its allowance.';
  input.refused = [{ source, refusal: 'no-gain', text, proof: { kind: 'no-gain', choice } }];
  for (const copy of copies(edited)) {
    copy.wrapInput = structuredClone(input);
    copy.wrapRequests = [{ source, requested: 'auto', cells: [group], state: 'refused', refusal: 'no-gain', text }];
  }
  edited.freeze!.wrapAutoBodies = [{ source, members: structuredClone(choice.members) }];
}

it('rejects overlapping one-line preflight bodies even when seats and anchors agree', async () => {
  const yaml = golden(routed), genuine = await draw(yaml), edited = await numericControl(yaml, 1);
  edited.document.groups.shelf!.lines = 'auto';
  forgeNoGain(edited, genuine, 'shelf', 'shelf', choice => {
    const probe = choice.probes[0]!;
    if (!('seats' in probe)) throw new Error('Expected the one-line seats');
    for (const seat of probe.seats) {
      const node = choice.preflight[seat.node]!, dx = -seat.x;
      seat.x = 0;
      node.bounds!.x += dx;
      for (const port of node.ports) {
        port.anchor!.x += dx;
        if (port.pill) port.pill.bounds.x += dx;
      }
    }
  });
  await rejectedAtEveryBoundary(genuine, edited, /packed preflight spacing/);
});

it('requires a completed first fit and stops when that fit met the budget', async () => {
  const { genuine, edited } = await editedCount(leaf, 'leaf', 5);
  for (const copy of copies(edited)) {
    copy.wrapInput!.auto!.allowances!.leaf = 174;
    copy.wrapInput!.auto!.basis!.overshoot = 'first';
  }
  await rejectedAtEveryBoundary(genuine, edited, /overshoot needs the completed first fit/);
  const checkpoint = clone(genuine);
  checkpoint.runtime = { stages: [] };
  for (const copy of copies(edited)) {
    copy.wrapInput!.auto!.basis!.overshoot = sorted(checkpoint);
  }
  await rejectedAtEveryBoundary(genuine, edited, /already met the budget/);
});

it('rejects a canton title floor that belongs to a different cell', async () => {
  const yaml = fixture('canton-floor'), genuine = await draw(yaml), edited = await numericControl(yaml, 1);
  edited.document.frames!.left!.lines = 'auto';
  if (edited.document.groups['left#0']?.lines !== undefined) edited.document.groups['left#0']!.lines = 'auto';
  expect(genuine.wrapInput!.auto!.choices![0]!.inset.minWidth).toBeCloseTo(42.1504);
  forgeNoGain(edited, genuine, 'left', 'left#0', choice => { choice.inset.minWidth = 544.5; });
  await rejectedAtEveryBoundary(genuine, edited, /title floor differs/);
});

it('does not let a routed refusal change the selected count even within the same line index', async () => {
  const genuine = await draw(fixture('stem-auto'));
  for (const lines of [3, 4]) {
    const edited = clone(genuine);
    for (const copy of copies(edited)) {
      const measurement = copy.wrapInput!.refused!.find(item => item.source === 'rack')!.proof!.measurement!;
      expect(measurement.lines).toBe(2);
      measurement.lines = lines;
    }
    await rejectedAtEveryBoundary(genuine, edited, /unproved attempted auto count/);
  }
});
