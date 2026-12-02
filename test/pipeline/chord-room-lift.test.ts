import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { layout, parse, serializeLayoutModel } from '../../src/index.js';
import type { Diagnostic, LayoutModel } from '../../src/index.js';
import { stepOverChords } from '../../src/layout/chord-clear.js';
import { CHORD_ROOM_DECLINED, CHORD_ROOM_TAKEN, roomChoiceTest } from '../../src/layout/read/chord-room.js';
import { liftSidesStand } from '../../src/layout/lift.js';
import { pathBends } from '../../src/layout/objective.js';
import { rebuildNodeGeometry } from '../../src/layout/node-geometry.js';
import { moveGroup } from '../../src/layout/skeleton-geometry.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

/**
 * The room choice and the group lift (field-2026-12 ticket 45). The prototype of ticket 15 took the room inside every run. On this sheet the
 * no-lift run then moved `row1` far to the right, the lift round read `row2` on the other side and declined the rise, and the sheet went from
 * 2 bent sessions to 12. The room is now a whole-sheet choice after the lift: the lift round decides on runs without room, and the judge of
 * the room choice keeps a run with room only when the published sheet is better. No sheet gets more bent links.
 */
const factories = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const LIFTED = 'a-lifted-row-keeps-its-lift-when-room-buys-nothing';
const document = () => parse(readFileSync(new URL(`../../goldens/synthetic/${LIFTED}.yaml`, import.meta.url), 'utf8'));
const copy = (model: LayoutModel): LayoutModel => JSON.parse(serializeLayoutModel(model)) as LayoutModel;
const bent = (model: LayoutModel): number => model.links.filter(link => link.layer === 'overlay' && (pathBends(link) ?? 0) > 0).length;
const notes = (model: LayoutModel, code: string): Diagnostic[] => model.diagnostics.filter(note => note.code === code);
const lifted = (model: LayoutModel): string[] => (model.groupLifts ?? []).filter(lift => lift.offset > 0).map(lift => `${lift.units.join('+')}:${lift.side}`);
const plain = (model: LayoutModel): string => { const json = copy(model); json.runtime = { stages: [] }; return JSON.stringify(json); };
afterEach(() => { delete roomChoiceTest.beforeTrial; });

describe('a lifted row keeps its lift under the room choice (ticket 45, the s4 regression)', () => {
  let published: Promise<LayoutModel> | undefined, trials = 0;
  const run = (): Promise<LayoutModel> => published ??= (async () => {
    roomChoiceTest.beforeTrial = () => { trials++; };
    return layout(document(), factories);
  })();

  it('the lift is the one of the command without room, and the sheet has no more bent sessions', async () => {
    const without = await layout(document(), { ...factories, testRoomOff: true }), model = await run();
    expect(lifted(without)).toEqual(['row2:right']);
    expect(lifted(model)).toEqual(lifted(without));
    expect(bent(model)).toBeLessThanOrEqual(bent(without));
    expect(bent(without)).toBe(2);
    // The declined trial changes nothing of the sheet but its note.
    const bare = copy(model);
    bare.diagnostics = bare.diagnostics.filter(note => note.code !== CHORD_ROOM_DECLINED);
    expect(plain(bare)).toBe(plain(without));
  }, 600000);

  it('the one trial with room is declined by the unified order, by name', async () => {
    const model = await run();
    expect(trials).toBe(1);
    expect(model.chordRoom).toBeUndefined();
    expect(notes(model, CHORD_ROOM_TAKEN)).toEqual([]);
    const declined = notes(model, CHORD_ROOM_DECLINED);
    expect(declined).toHaveLength(1);
    const read = /^The sheet does not take room in x for its straight overlay chords: the sheet is not better with the room by the unified order \((\d+) bent links, \d+ turns and \d+ crossings, against (\d+) bent links, \d+ turns and \d+ crossings without it\)\.$/.exec(declined[0]!.message);
    expect(read).not.toBeNull();
    expect(Number(read![1])).toBeGreaterThanOrEqual(Number(read![2]));
    expect(Number(read![2])).toBe(bent(model));
  }, 600000);

  it('a step with room keeps the lifted row on its recorded side (R1: the reading the validator refuses by)', async () => {
    const model = await run();
    expect(liftSidesStand(model)).toBe(true);
    // The reading itself: `row2` moved to the other side of `row1` no longer stands on its recorded side.
    const turned = copy(model), row1 = turned.groups['row1']!.bounds!, row2 = turned.groups['row2']!;
    moveGroup(turned, row2, row1.x - 60 - row2.bounds!.width - row2.bounds!.x, 0);
    rebuildNodeGeometry(turned, row2.nodes, 'current');
    expect(liftSidesStand(turned)).toBe(false);
    // The step with room on the published sheet: whatever it moves, the side stands.
    const stepped = copy(model);
    stepped.chordRoom = {};
    stepOverChords(stepped, undefined);
    expect(liftSidesStand(stepped)).toBe(true);
  }, 600000);
});
