import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { layout, parse, score, serializeLayoutModel } from '../../src/index.js';
import { restoreLayoutModel } from '../../src/internal.js';
import type { Diagnostic, LayoutModel } from '../../src/index.js';
import type { LayoutOptions } from '../../src/pipeline/index.js';
import { clearFirst, roomAsked, roomyGroups, stepOverChords } from '../../src/layout/chord-clear.js';
import { CHORD_ROOM_DECLINED, CHORD_ROOM_SIZE_CAPPED, CHORD_ROOM_TAKEN, CHORD_ROOM_TRIAL_SKIPPED, judgeRoomChoice, ROOM_SIZE_CAP, roomCappedMessage, roomChoiceTest, roomSkippedMessage, takenMessage } from '../../src/layout/read/chord-room.js';
import { selectAnchorTier } from '../../src/layout/lanes.js';
import { pathBends } from '../../src/layout/objective.js';
import { rebuildNodeGeometry } from '../../src/layout/node-geometry.js';
import { moveGroup } from '../../src/layout/skeleton-geometry.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

/**
 * Room in x for the straight chord (field-2026-12 ticket 45, owner ruling 2026-12-02 "Room in x"). A straight overlay chord between two tiers
 * keeps the tiers between free of nodes. The step over chords of 7f had two limits: all moves together added at most 5 % to the canvas width,
 * and a group of the anchor tier never moved. With room, a plain group with no routed link out moves whole to the nearest x where it stands on
 * no chord. The command takes the room by a whole-sheet choice: one trial run, kept only when the published sheet is better.
 */
const factories = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const fixture = (name: string): string => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const CAP = 'a-row-between-two-tiers-takes-room-in-x-past-the-sheet';
const ANCHOR = 'an-anchor-row-takes-room-in-x-beside-the-chords';
const BUDGET = 'a-room-past-the-width-budget-is-declined';
const PLAIN = 'a-linked-node-steps-out-of-a-straight-chord';
const cache = new Map<string, Promise<LayoutModel>>();
/** The command as it publishes, and the command with the room choice off (the sheet before this ticket). Each is laid out once. */
const run = (name: string, extra: LayoutOptions = {}, key = ''): Promise<LayoutModel> => {
  const id = `${name}|${key}`;
  if (!cache.has(id)) cache.set(id, layout(parse(fixture(name)), { ...factories, ...extra }));
  return cache.get(id)!;
};
const off = (name: string): Promise<LayoutModel> => run(name, { testRoomOff: true }, 'off');
const copy = (model: LayoutModel): LayoutModel => JSON.parse(serializeLayoutModel(model)) as LayoutModel;
const sessions = (model: LayoutModel) => model.links.filter(link => link.layer === 'overlay');
const bent = (model: LayoutModel): number => sessions(model).filter(link => (pathBends(link) ?? 0) > 0).length;
const notes = (model: LayoutModel, code: string): Diagnostic[] => model.diagnostics.filter(note => note.code === code);
const gates = (model: LayoutModel): string[] => Object.entries(score(model).snapshot.gates).filter(([, gate]) => !gate.passed).map(([id]) => id);
const plain = (model: LayoutModel): string => { const json = copy(model); json.runtime = { stages: [] }; return JSON.stringify(json); };
afterEach(() => { delete roomChoiceTest.beforeTrial; delete roomChoiceTest.sizeCap; });

describe('the row between two tiers takes room past the box of the sheet (ticket 45, the canvas limit)', () => {
  it('without room the row stands on the chords inside the sheet, and four sessions bend', async () => {
    const model = await off(CAP);
    // `edge` is the anchor tier, so `access` was a mover before the ticket too: the box of the sheet and the 5 % share held it.
    expect(selectAnchorTier(model)).toBe(model.groups['edge']!.tier);
    expect(roomyGroups(model).has('access')).toBe(true);
    expect(roomAsked(model)).toEqual(['access']);
    expect(bent(model)).toBe(4);
    expect(model.chordRoom).toBeUndefined();
    // The step without the record keeps its limits: on the published sheet it leaves the row on the chords.
    const again = copy(model);
    stepOverChords(again, undefined);
    expect(roomAsked(again)).toEqual(['access']);
  }, 120000);

  it('with room the row moves whole to the nearest clear x, the sheet widens past 5 %, and every session is one straight segment', async () => {
    const without = await off(CAP), model = await run(CAP);
    expect(bent(model)).toBe(0);
    for (const link of sessions(model)) expect(link.path!.segments, link.id).toHaveLength(1);
    expect(roomAsked(model)).toEqual([]);
    expect(gates(model)).toEqual([]);
    expect(model.canvas!.width).toBeGreaterThan(without.canvas!.width * 1.05);
    // Whole: the nodes keep their places in the box, and the row keeps its y.
    const lead = (m: LayoutModel): number[] => m.groups['access']!.nodes.map(id => m.nodes[id]!.bounds!.x - m.groups['access']!.bounds!.x);
    expect(lead(model).map(x => Math.round(x * 100))).toEqual(lead(without).map(x => Math.round(x * 100)));
    // Nearest: one pixel back toward the chords puts the row on a chord again.
    const back = copy(model), group = back.groups['access']!;
    const hubs = back.groups['reflectors']!.bounds!, towards = Math.sign(hubs.x + hubs.width / 2 - (group.bounds!.x + group.bounds!.width / 2));
    moveGroup(back, group, towards, 0);
    rebuildNodeGeometry(back, group.nodes, 'current');
    expect(roomAsked(back)).toEqual(['access']);
  }, 120000);

  it('the command records the choice once: both tallies, one note, and a restore accepts it', async () => {
    const without = await off(CAP), model = await run(CAP);
    const choice = model.chordRoom!.choice!;
    expect(choice.without.overlay.bent).toBe(bent(without));
    expect(choice.with.overlay.bent).toBe(0);
    expect(notes(model, CHORD_ROOM_TAKEN).map(note => [note.stage, note.severity, note.message, note.owners])).toEqual([['placement', 'info', takenMessage(choice), [{ kind: 'group', id: 'access' }]]]);
    expect(notes(model, CHORD_ROOM_DECLINED)).toEqual([]);
    expect(() => restoreLayoutModel(serializeLayoutModel(model))).not.toThrow();
  }, 120000);
});

describe('a row of the anchor tier takes room beside the chords (ticket 45, the anchor limit)', () => {
  it('without room no group of the anchor tier moves, and the sessions to the far row bend', async () => {
    const model = await off(ANCHOR);
    expect(selectAnchorTier(model)).toBe(model.groups['access']!.tier);
    expect(roomAsked(model)).toEqual(['access']);
    expect(bent(model)).toBeGreaterThan(0);
    const again = copy(model), x = again.groups['access']!.bounds!.x;
    stepOverChords(again, undefined);
    expect(again.groups['access']!.bounds!.x).toBe(x);
  }, 120000);

  it('with room the anchor row moves whole off the chords, and every session is one straight segment', async () => {
    const without = await off(ANCHOR), model = await run(ANCHOR);
    expect(selectAnchorTier(model)).toBe(model.groups['access']!.tier);
    expect(bent(model)).toBe(0);
    expect(roomAsked(model)).toEqual([]);
    expect(gates(model)).toEqual([]);
    expect(model.chordRoom!.choice!.without.overlay.bent).toBe(bent(without));
    expect(notes(model, CHORD_ROOM_TAKEN)).toHaveLength(1);
    // The other rows are not movers of the rule here: the far row stands under the reflectors as before, within the canvas shift.
    const centre = (m: LayoutModel, id: string): number => m.groups[id]!.bounds!.x + m.groups[id]!.bounds!.width / 2;
    expect(centre(model, 'edge') - centre(model, 'reflectors')).toBeCloseTo(centre(without, 'edge') - centre(without, 'reflectors'), 1);
  }, 120000);
});

describe('the judge of the room choice refuses (ticket 45)', () => {
  it('a room that passes the width budget is declined by name, and the sheet without room publishes', async () => {
    const without = await off(BUDGET), model = await run(BUDGET);
    expect(model.chordRoom).toBeUndefined();
    expect(model.canvas!.width).toBeLessThanOrEqual(420);
    expect(notes(model, CHORD_ROOM_TAKEN)).toEqual([]);
    const declined = notes(model, CHORD_ROOM_DECLINED);
    expect(declined).toHaveLength(1);
    expect(declined[0]!.message).toMatch(/^The sheet does not take room in x for its straight overlay chords: the sheet is \d+\.\d\d px wide with the room, past the width limit of 420\.00 px\.$/);
    expect(notes(model, 'WIDTH_BUDGET_UNMET')).toEqual([]);
    const bare = copy(model);
    bare.diagnostics = bare.diagnostics.filter(note => note.code !== CHORD_ROOM_DECLINED);
    expect(plain(bare)).toBe(plain(without));
    expect(() => restoreLayoutModel(serializeLayoutModel(model))).not.toThrow();
  }, 120000);

  it('keeps the run with room only when the published sheet is better by the unified order, inside the width limit', async () => {
    const without = await off(CAP), room = await run(CAP);
    const kept = judgeRoomChoice(without, room);
    expect(kept.keep).toBe(true);
    expect(kept.tallies).toEqual({ without: room.chordRoom!.choice!.without, with: room.chordRoom!.choice!.with });
    expect(kept.guards).toEqual(room.chordRoom!.choice!.guards);
    // A tie keeps the run without room: a room that buys nothing does not widen the sheet.
    expect(judgeRoomChoice(without, without)).toMatchObject({ keep: false, reason: expect.stringMatching(/^the sheet is not better with the room by the unified order \(4 bent links, /) });
    // More bent links with the room: refused, whatever the sheet.
    expect(judgeRoomChoice(room, without)).toMatchObject({ keep: false, reason: expect.stringMatching(/^the sheet is not better with the room by the unified order/) });
    // The width limit of the publication fit.
    expect(judgeRoomChoice(without, room, { maxWidth: without.canvas!.width })).toMatchObject({ keep: false, reason: expect.stringMatching(/past the width limit of/) });
    expect(judgeRoomChoice(without, room, { maxWidth: room.canvas!.width }).keep).toBe(true);
  }, 120000);
});

describe('the trigger and the bound of the room choice (ticket 45, R4)', () => {
  it('a sheet where no plain group stands on a straight chord runs no trial and publishes the same sheet', async () => {
    let trials = 0;
    roomChoiceTest.beforeTrial = () => { trials++; };
    const model = await layout(parse(fixture(PLAIN)), factories);
    expect(trials).toBe(0);
    expect(roomAsked(model)).toEqual([]);
    expect(model.chordRoom).toBeUndefined();
    expect([CHORD_ROOM_TAKEN, CHORD_ROOM_DECLINED, CHORD_ROOM_TRIAL_SKIPPED].flatMap(code => notes(model, code))).toEqual([]);
    expect(plain(model)).toBe(plain(await off(PLAIN)));
  }, 120000);

  it('one trial for each command, and a caller cannot start a run with room', async () => {
    let trials = 0;
    roomChoiceTest.beforeTrial = () => { trials++; };
    const model = await layout(parse(fixture(CAP)), factories);
    expect(trials).toBe(1);
    expect(model.chordRoom?.choice).toBeDefined();
    // `layout` removes a caller's `chordRoom`: the sheet with no trigger has no record.
    const given = await layout(parse(fixture(PLAIN)), { ...factories, chordRoom: true });
    expect(given.chordRoom).toBeUndefined();
  }, 120000);

  it('a sheet above the size cap runs no trial, and names it', async () => {
    // The cap is the one of the lift trials; the sheet has 2 + 3 + 4 nodes and 14 links.
    expect(ROOM_SIZE_CAP).toBe(150);
    let trials = 0;
    roomChoiceTest.beforeTrial = () => { trials++; };
    roomChoiceTest.sizeCap = 22;
    const capped = await layout(parse(fixture(CAP)), factories);
    expect(trials).toBe(0);
    expect(capped.chordRoom).toBeUndefined();
    expect(notes(capped, CHORD_ROOM_SIZE_CAPPED).map(note => [note.stage, note.severity, note.message])).toEqual([['placement', 'info', roomCappedMessage(23, 22)]]);
    expect(bent(capped)).toBe(4);
    // At the cap the trial runs.
    roomChoiceTest.sizeCap = 23;
    expect((await layout(parse(fixture(CAP)), factories)).chordRoom?.choice).toBeDefined();
    expect(trials).toBe(1);
  }, 120000);

  it('a budget with no time left decides nothing: the sheet without room publishes, and the skip is named', async () => {
    let trials = 0, spent = false;
    roomChoiceTest.beforeTrial = () => { trials++; };
    const model = await layout(parse(fixture(CAP)), { ...factories, budget: { remainingMs: () => (spent ? 0 : Number.POSITIVE_INFINITY), share: ms => ms },
      onProgress: progress => { if (progress.stage === 'link-labels' && progress.trial === undefined) spent = true; } });
    expect(trials).toBe(0);
    expect(model.chordRoom).toBeUndefined();
    expect(notes(model, CHORD_ROOM_TRIAL_SKIPPED).map(note => [note.stage, note.severity, note.message]))
      .toEqual([['placement', 'info', roomSkippedMessage({ code: 'deadline', message: 'the command budget has no time left for the trial' })]]);
    expect(bent(model)).toBe(4);
  }, 120000);
});

describe('restore checks the room record (ticket 45, R5)', () => {
  it('refuses a record the command cannot have written', async () => {
    const model = await run(CAP), without = await off(CAP);
    const forge = (from: LayoutModel, edit: (json: LayoutModel) => void): string => { const json = copy(from); edit(json); return JSON.stringify(json); };
    const refused = (text: string, why: RegExp): void => { expect(() => restoreLayoutModel(text)).toThrow(why); };
    refused(forge(model, json => { json.diagnostics = json.diagnostics.filter(note => note.code !== CHORD_ROOM_TAKEN); }), /chord room record is forged: a choice that is not named once/);
    refused(forge(model, json => { const choice = json.chordRoom!.choice!, { with: kept, without: base } = choice; json.chordRoom = { choice: { ...choice, with: base, without: kept } }; }), /not better than its tally without it/);
    refused(forge(model, json => { json.chordRoom!.choice!.with.overlay.turns += 2; json.chordRoom!.choice!.with.overlay.bent += 1; }), /not the tally of the published model/);
    refused(forge(model, json => { (json.chordRoom as Record<string, unknown>)['mode'] = 'on'; }), /unknown field/);
    refused(forge(model, json => { json.chordRoom = {}; }), /a taken note without a choice/);
    refused(forge(model, json => { (json as { chordRoom: unknown }).chordRoom = []; }), /the record is not an object/);
    refused(forge(without, json => { json.diagnostics.push({ stage: 'placement', severity: 'info', code: CHORD_ROOM_TAKEN, message: 'forged' }); }), /a taken note without a record/);
    refused(forge(model, json => { json.diagnostics.push({ stage: 'placement', severity: 'info', code: CHORD_ROOM_DECLINED, message: 'forged' }); }), /names a declined, a skipped or a capped trial/);
  }, 120000);
});

describe('clearFirst (ticket 45)', () => {
  it('gives every clear x first, in the order of the candidates, then the others', () => {
    // The mover stands at 100. The chords ban the moves (-30, 40) and (40, 90), so the x (70, 140) and (140, 190).
    const banned = [{ low: -30, high: 40 }, { low: 40, high: 90 }];
    expect(clearFirst([110, 90, 60, 190, 30, 220], 100, banned)).toEqual([60, 190, 30, 220, 110, 90]);
    // An edge of a banned run is clear (the runs are open, and a painted run ends where the paint ends), and so is the edge two runs share.
    expect(clearFirst([70, 140, 40, 200], 100, banned)).toEqual([70, 140, 40, 200]);
    // No clear x at all: the candidates as they came.
    expect(clearFirst([110, 120], 100, banned)).toEqual([110, 120]);
  });
});
