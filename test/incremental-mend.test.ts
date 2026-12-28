// The search for a choice that gives a drawing when the first one fails in more than one place (`mend.ts`).
import { describe, expect, it } from 'vitest';
import { mend, type Failed } from '../src/auto/incremental/mend.js';
import type { Choice } from '../src/auto/incremental/propose.js';

const concerns = (key: string, fault: ReadonlySet<string>) => fault.has(key.split(' ')[1]!);
/** A sheet where `faults` names the objects that fail for a choice. Each object has one question with `answers` answers. */
function sheet(objects: string[], answers: number, faults: (at: (id: string) => number) => string[], limit = Infinity) {
  let count = 0;
  const tried: string[] = [], counts = new Map(objects.map(id => ['place ' + id, answers]));
  const attempt = (choice: Choice): { drawing: string } | Failed | 'known' | undefined => {
    const text = JSON.stringify([...choice].filter(([, n]) => n).sort());
    if (tried.includes(text)) return 'known';
    if (count >= limit) return undefined;
    count++;
    tried.push(text);
    const found = faults(id => choice.get('place ' + id) ?? 0);
    return found.length ? { errors: found, step: 1, faults: found.map(id => new Set([id])), counts } : { drawing: text };
  };
  const found = mend(attempt(new Map()) as Failed, concerns, attempt);
  return { found: found && Object.fromEntries([...found.choice].filter(([, n]) => n)), count };
}

describe('the search after a drawing that fails', () => {
  it('needs no more drawings for ten independent faults than for one', () => {
    const ids = [...'abcdefghij'], one = sheet(['a'], 5, at => at('a') === 4 ? [] : ['a']), ten = sheet(ids, 5, at => ids.filter(id => at(id) !== 4));
    expect(ten).toEqual({ count: one.count, found: Object.fromEntries(ids.map(id => ['place ' + id, 4])) });
  });
  it('keeps the changes that helped when each object needs another one', () => {
    const need: Record<string, number> = { a: 1, b: 3, c: 2 }, { found, count } = sheet(['a', 'b', 'c'], 5, at => Object.keys(need).filter(id => at(id) !== need[id]));
    expect(found).toEqual({ 'place a': 1, 'place b': 3, 'place c': 2 });
    expect(count).toBe(4);
  });
  it('changes another object when the own changes of a fault do not help', () => {
    expect(sheet(['a', 'b', 'c'], 3, at => at('c') === 2 ? [] : ['a']).found).toEqual({ 'place c': 2 });
  });
  it('drops an earlier change that brings its fault back', () => {
    // Object b fails until c moves, and then a may not have moved.
    expect(sheet(['a', 'b', 'c'], 2, at => at('c') ? (at('a') ? ['a'] : []) : [...(at('a') ? [] : ['a']), 'b']).found).toEqual({ 'place c': 1 });
  });
  it('ends when no choice helps, or when the work is used up', () => {
    expect(sheet(['a', 'b'], 3, () => ['a'])).toEqual({ found: undefined, count: 5 });
    expect(sheet(['a', 'b'], 30, () => ['a', 'b'], 7)).toEqual({ found: undefined, count: 7 });
  });
});
