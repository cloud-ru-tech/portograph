import { appendFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout } from '../../src/index.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { wrapSheets } from './row-wrap-sheets.js';

it.each([false, true])('keeps 200 seeded wraps through publication with moves=%s', async moves => {
  const count = { sheets: 0, placed: 0, lostLines: 0, blockedCuts: 0 };
  const faults: string[] = [];
  for (const [at, document] of wrapSheets(moves).entries()) {
    count.sheets++;
    try {
      const model = await layout(document, { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
      count.placed += model.rowWraps?.length ?? 0;
      count.blockedCuts += model.diagnostics.filter(note => note.code === 'LINK_LABEL_ROOM_UNRESERVED'
        && note.message.includes('the room would split the wrapped row')).length;
    } catch (error) {
      const message = String(error);
      if (message.includes('lost-lines')) count.lostLines++;
      faults.push('Sheet ' + at + ': ' + message);
    }
  }
  if (process.env.PORTOGRAPH_WRAP_FUZZ_REPORT) {
    appendFileSync(process.env.PORTOGRAPH_WRAP_FUZZ_REPORT, JSON.stringify({ moves, ...count, faults }) + '\n');
  }
  expect(faults).toEqual([]);
  expect(count.lostLines).toBe(0);
  expect(count.placed).toBe(200);
}, 180_000);
