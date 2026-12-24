import { expect, it } from 'vitest';
import type { ClassFields as BrowserFields, LineStyle } from '../src/browser.js';
import type { ClassFields, ClassStyle } from '../src/index.js';

/* The compiler reads these: `ClassStyle` is a union, so a user extends `ClassFields` and checks `line`. */
interface Extra extends ClassFields { note: string }
interface BrowserExtra extends BrowserFields { note: string }

it('lets a user extend the fields of a class and needs a check of line', () => {
  const extra: Extra = { note: 'n' }, browser: BrowserExtra = { note: 'b', line: 'dotted' };
  const style: ClassStyle = { title: { fontSize: 12 } };
  // @ts-expect-error `line` is optional
  const unchecked: LineStyle = style.line;
  const checked: LineStyle = browser.line ?? 'solid';
  expect([extra.note, unchecked, checked]).toEqual(['n', undefined, 'dotted']);
});
