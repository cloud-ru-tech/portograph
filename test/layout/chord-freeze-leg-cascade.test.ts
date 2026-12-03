import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, score, serializeLayoutModel } from '../../src/index.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { createAttempt } from './phase-two-fixture.js';

const yaml = readFileSync(new URL('../../goldens/synthetic/direct-families-take-chords-without-fallback-legs.yaml', import.meta.url), 'utf8');
const draw = () => layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt, testMaxReruns: 0 });

it('freezes chords that clear each other instead of testing their fallback legs', async () => {
  const model = await draw();
  const members = model.directFamilies!.flatMap(family => family.members);
  for (const link of ['link-6', 'link-9', 'link-10']) {
    expect(model.frozenChords).toContain(link);
    expect(members.find(member => member.link === link)).toEqual({ link, mode: 'direct' });
  }
  expect(score(model).snapshot.gates.G6.violations).toEqual([]);
});

it('keeps the drawing when sorted JSON restores the frozen chords', async () => {
  const model = await draw();
  const sorted = JSON.stringify(JSON.parse(serializeLayoutModel(model)), (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, (value as Record<string, unknown>)[key]])) : value);
  const restored = restoreFinalLayout(sorted);
  expect(restored.frozenChords).toEqual(model.frozenChords);
  expect(render(restored)).toBe(render(model));
});
