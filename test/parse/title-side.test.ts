import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse, parseWithDiagnostics } from '../../src/parse/index.js';

const sheet = (name: string): string => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');

describe('group titleSide', () => {
  it.each([
    ['tier group', 'a-fed-group-authors-a-bottom-title', 'cedar'],
    ['canton', 'a-canton-authors-a-bottom-title', 'grove'],
    ['canton member', 'a-member-and-child-author-bottom-titles', 'branch'],
    ['child group', 'a-member-and-child-author-bottom-titles', 'twig'],
    ['flank', 'a-flank-authors-a-bottom-title', 'vale'],
  ])('validates the title side of a %s', (_kind, name, id) => {
    const source = sheet(name);
    const assign = (value: string): string => source.replace(new RegExp(`(  ${id}: .*titleSide: )bottom`), `$1${value}`);
    expect(parse(source).groups[id]?.titleSide).toBe('bottom');
    expect(parse(assign('top')).groups[id]?.titleSide).toBe('top');
    for (const value of ['left', 'null', 'true', '1']) {
      expect(parseWithDiagnostics(assign(value)).diagnostics).toContainEqual(expect.objectContaining({
        path: `$.groups.${id}.titleSide`, code: 'INVALID_TYPE', severity: 'error', stage: 'parse',
      }));
    }
    const omitted = source.replace(new RegExp(`(  ${id}: .*)titleSide: bottom, `), '$1');
    expect(parse(omitted).groups[id]).not.toHaveProperty('titleSide');
  });
});
