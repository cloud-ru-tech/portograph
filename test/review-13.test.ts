import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkSheet, parseInput } from '../src/index.js';

const read = (name: string) => readFileSync(new URL(`./fixtures/review-11/${name}`, import.meta.url), 'utf8');
const labels = (b: string, c: string) => {
  const doc = parseInput(read('zwsp-ab.input.yaml'));
  doc.nodes.b!.label = b; doc.nodes.c!.label = c;
  return doc;
};
const codes = async (b: string, c: string) => (await checkSheet(labels(b, c), read('plain-ab.layout.yaml'))).defects.map(d => d.code);

describe('review 13: the review 11 fixes reject only what readers cannot tell apart', () => {
  it('10: a code point that changes the shaping or the direction keeps two labels apart', async () => {
    expect(await codes('\u0628\u0628', '\u0628\u200C\u0628')).toEqual([]);
    expect(await codes('abc', '\u202Eabc')).toEqual([]);
    // A zero-width space draws nothing: still one label.
    expect(await codes('leaf', 'le\u200Baf')).toEqual(['node-identity']);
  });

  it('11: a comma without a space in a listed name does not hide the list boundaries', async () => {
    const doc = parseInput(read('comma-1.input.yaml'));
    doc.nodes.b!.label = 'B,C'; doc.nodes.e!.label = 'C,D';
    expect((await checkSheet(doc, read('comma.layout.yaml'))).defects).toEqual([]);
  });
});
