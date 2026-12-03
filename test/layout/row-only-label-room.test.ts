import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { layout, parse } from '../../src/index.js';
import * as bands from '../../src/layout/bands.js';
import * as guard from '../../src/layout/label-room-guard.js';
import * as paths from '../../src/layout/overlay-paths.js';
import { findPort } from '../../src/layout/row-paths.js';
import { readCacheCounts } from '../../src/model/read-cache.js';
import type { LayoutModel } from '../../src/model/layout.js';
import { createAttempt } from './phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const place = (file: string): Promise<LayoutModel> => layout(parse(readFileSync(new URL(`../../goldens/${file}`, import.meta.url), 'utf8')), {
  createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt,
});
const hintedSheet = 'synthetic/an-overlay-turns-once-into-a-lateral-side-west-last.yaml';

/** Without the memo, every guard reading reaches the producer. Run its old and new paths on the same JSON input. */
async function compareGuardReads(run: () => Promise<void>): Promise<number> {
  const reserve = bands.reserveLinkLabelRoom;
  const memo = vi.spyOn(guard, 'openRowReadingMemo').mockReturnValue(() => undefined);
  let compared = 0, firstDifference: string | undefined;
  const before = readCacheCounts().rowRoomReading;
  const reader = vi.spyOn(bands, 'reserveLinkLabelRoom').mockImplementation((model, shortfalls = [], gapRoom, only) => {
    try {
      if (only !== 'rows') return reserve(model, shortfalls, gapRoom, only);
      const old = structuredClone(shortfalls), copy = JSON.parse(JSON.stringify(model)) as LayoutModel;
      const expected = reserve(copy, old, undefined, 'rows', true);
      const actual = reserve(model, shortfalls, gapRoom, only);
      compared++;
      if (expected !== actual || JSON.stringify(old) !== JSON.stringify(shortfalls)) {
        firstDifference ??= `read ${compared}: ${JSON.stringify(old)} != ${JSON.stringify(shortfalls)}`;
      }
      return actual;
    } finally { reader.mockClear(); }
  });
  try { await run(); } finally { reader.mockRestore(); memo.mockRestore(); }
  expect(readCacheCounts().rowRoomReading).toEqual(before);
  expect(firstDifference).toBeUndefined();
  return compared;
}

it('keeps every row-guard reading on the large sheet', async () => {
  expect(await compareGuardReads(async () => { await place('real/ntp.yaml'); })).toBeGreaterThan(1_000);
});

it('keeps the shortfall of a hinted cross-tier L and skips the path without the hint', async () => {
  const compared = await compareGuardReads(async () => {
    const model = structuredClone(await place(hintedSheet));
    const link = model.links.find(item => item.layer === 'overlay')!;
    const from = findPort(model, link.attachments!.from)!, to = findPort(model, link.attachments!.to)!;
    expect([from.sideHint, to.sideHint]).toContain(true);
    const tier = (node: string): number | undefined => model.groups[model.document.nodes[node]!.group]!.tier;
    expect(tier(from.ref.node)).not.toBe(tier(to.ref.node));
    model.document.links[link.sourceIndex]!.label = 'A longer description of the health probe across the site and back through the outlet to the relay that reports it';
    // Shorten the vertical run so that the horizontal run of the hinted L owns the label room.
    for (const id of ['lb', 'shim', 'pad', 'mid', 'cache']) {
      const node = model.nodes[id]!;
      node.bounds!.y += 100;
      for (const port of node.ports) {
        port.anchor!.y += 100;
        if (port.pill) port.pill.bounds.y += 100;
      }
    }
    expect(paths.overlayPath(model, link).segments).toHaveLength(2);
    expect(guard.rowRoomShortOf(model)).toContain(link.id);

    delete from.sideHint;
    delete to.sideHint;
    // Keep the yield decision fixed. This counts only the path reads of the row branch.
    model.labelYields ??= {};
    // The row branch reads the path through `overlayLabelPath` (field ticket 28), which calls `overlayPath` inside its own module, out of a
    // spy's reach: count the reads through both exports.
    const path = vi.spyOn(paths, 'overlayPath'), labelPath = vi.spyOn(paths, 'overlayLabelPath');
    try {
      expect(guard.rowRoomShortOf(model)).toEqual([]);
      // The reference still computes the path. Only that read may reach the path of this link.
      expect([...path.mock.calls, ...labelPath.mock.calls].filter(([, item]) => item.id === link.id)).toHaveLength(1);
    } finally { path.mockRestore(); labelPath.mockRestore(); }
  });
  expect(compared).toBeGreaterThan(1);
});
