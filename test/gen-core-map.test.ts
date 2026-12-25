import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('scripts/gen-core-map.mjs', () => {
  it.each([
    ['compact', 'goldens/synthetic/a-core-map-with-one-dwdm-node-in-each-hub.yaml'],
    ['expanded', 'goldens/synthetic/a-core-map-with-one-dwdm-node-for-each-destination.yaml'],
    ['compact provider-row', 'goldens/synthetic/a-core-map-keeps-its-providers-on-one-row-with-one-dwdm-node-in-each-hub.yaml'],
    ['expanded provider-row', 'goldens/synthetic/a-core-map-keeps-its-providers-on-one-row-with-one-dwdm-node-for-each-destination.yaml'],
  ])('writes the committed %s sheet', (args, sheet) => {
    const text = execFileSync(process.execPath, ['scripts/gen-core-map.mjs', ...args.split(' ')], { encoding: 'utf8' });
    expect(text).toBe(readFileSync(sheet, 'utf8'));
  });
});
