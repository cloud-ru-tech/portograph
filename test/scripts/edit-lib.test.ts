import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { linkIds, parse, stringifyInput } from '../../src/index.js';
import { EDITS, edited } from '../../scripts/edit-lib.mjs';

// A sheet with a place for every edit: names that can be shorter, and two parallel links.
const doc = parse(readFileSync('goldens/synthetic/an-edit-keeps-the-devices-that-it-does-not-touch.yaml', 'utf8')
  .replace(/^ {2}([abxy]): \{/gm, '  $1: {label: Device $1, ').replace('links:', 'links:\n  - [a, b]\n  - [a, b]'));

describe('the edits of the edit corpus', () => {
  it.each(EDITS)('%s gives the same valid sheet each time and leaves its input alone', (kind) => {
    const was = structuredClone(doc), once = edited(doc, kind, 'seed', linkIds(doc)), twice = edited(doc, kind, 'seed', linkIds(doc));
    expect(once).toBeDefined();
    expect(twice).toEqual(once);
    expect(doc).toEqual(was);
    const text = stringifyInput(once!.doc);
    expect(text).not.toBe(stringifyInput(doc));
    expect(() => parse(text)).not.toThrow();
  });
});
