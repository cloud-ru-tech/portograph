import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as readYaml, stringify as writeYaml } from 'yaml';
import { layout, parse, serializeLayoutModel } from '../../src/index.js';
import { restoreFinalLayout, restoreLayoutModel } from '../../src/internal.js';
import type { Diagnostic, LayoutModel } from '../../src/index.js';
import { roomWidthLimit, type LayoutOptions } from '../../src/pipeline/index.js';
import { bannedFor, clearFirst, roomAsked, roomyGroups, stepOverChords } from '../../src/layout/chord-clear.js';
import { CHORD_ROOM_DECLINED, CHORD_ROOM_TAKEN, CHORD_ROOM_TRIAL_SKIPPED, guardRise, judgeRoomChoice, ROOM_GUARD_KEYS, roomChoiceTest, roomGuards, roomSkippedMessage } from '../../src/layout/read/chord-room.js';
import { growthChoiceTest } from '../../src/layout/read/move-before-grow.js';
import { selectAnchorTier } from '../../src/layout/lanes.js';
import { drawnMixedCrossings as mixedCrossings } from '../../src/layout/read/chord-room.js';
import { pathBends } from '../../src/layout/objective.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

/**
 * The review of field-2026-12 ticket 45 (room in x for the straight chord): six blockers and three findings to fix, one describe block each.
 * The first build of the rule is tested in `chord-room.test.ts`.
 */
const factories = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const fixture = (name: string): string => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const CAP = 'a-row-between-two-tiers-takes-room-in-x-past-the-sheet';
const ANCHOR = 'an-anchor-row-takes-room-in-x-beside-the-chords';
const TOGETHER = 'two-plain-rows-of-one-tier-take-room-in-x-together';
const LINKLESS = 'a-linkless-row-of-the-anchor-tier-takes-room-in-x';
const GROWTH = 'a-default-growth-sheet-runs-one-room-trial';
const WALL = 'a-room-that-crosses-a-routed-link-is-declined';
const FREE = 'a-free-client-group-with-auto-arrange-off-takes-room-in-x';
const cache = new Map<string, Promise<LayoutModel>>();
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
const plain = (model: LayoutModel): string => { const json = copy(model); json.runtime = { stages: [] }; return JSON.stringify(json); };
afterEach(() => { delete roomChoiceTest.beforeTrial; delete roomChoiceTest.sizeCap; delete growthChoiceTest.beforeTrial; });

describe('the guards of the room judge (review blockers 1 and 6)', () => {
  const none = { linkOverForeignPill: 0, linkOverForeignName: 0, pillOverNodeName: 0, pillOverPill: 0, nodeOutsideFrame: 0, mixedCrossings: 0 };

  it('reads the five scene counters and the crossings of an overlay link and a routed link, and refuses a count that rises', () => {
    expect([...ROOM_GUARD_KEYS]).toEqual(['linkOverForeignPill', 'linkOverForeignName', 'pillOverNodeName', 'pillOverPill', 'nodeOutsideFrame', 'mixedCrossings']);
    expect(guardRise(none, none)).toBeUndefined();
    // A count that falls or stays is no refusal, also when another count is above zero on both sides.
    expect(guardRise({ ...none, linkOverForeignName: 3, linkOverForeignPill: 1 }, { ...none, linkOverForeignPill: 1 })).toBeUndefined();
    for (const key of ROOM_GUARD_KEYS) expect(guardRise(none, { ...none, [key]: 1 }), key).toMatch(/rises with the room \(1, against 0 without it\)$/);
    expect(guardRise(none, { ...none, linkOverForeignPill: 1 })).toMatch(/^the count of links over a foreign port pill rises/);
    expect(guardRise({ ...none, mixedCrossings: 2 }, { ...none, mixedCrossings: 4 })).toBe('the count of crossings of an overlay link and a routed link rises with the room (4, against 2 without it)');
  });

  it('a room that adds a crossing of an overlay link and a routed link is declined, and the sheet without room publishes', async () => {
    const without = await off(WALL), model = await run(WALL);
    expect(roomAsked(without)).toEqual(['access']);
    expect(model.chordRoom).toBeUndefined();
    expect(notes(model, CHORD_ROOM_TAKEN)).toEqual([]);
    expect(notes(model, CHORD_ROOM_DECLINED).map(note => note.message)).toEqual([expect.stringMatching(/the count of crossings of an overlay link and a routed link rises with the room \(\d+, against \d+ without it\)\.$/)]);
    expect(mixedCrossings(model)).toBe(mixedCrossings(without));
    const bare = copy(model);
    bare.diagnostics = bare.diagnostics.filter(note => note.code !== CHORD_ROOM_DECLINED);
    expect(plain(bare)).toBe(plain(without));
  }, 180000);

  it('a kept run records the guards of both runs, and none of them rises', async () => {
    for (const name of [CAP, ANCHOR]) {
      const without = await off(name), model = await run(name);
      const guards = model.chordRoom!.choice!.guards;
      expect(guards.with, name).toEqual(roomGuards(model));
      expect(guards.without, name).toEqual(roomGuards(without));
      for (const key of ROOM_GUARD_KEYS) expect(guards.with[key], `${name} ${key}`).toBeLessThanOrEqual(guards.without[key]);
      // The judge refuses the same pair of sheets when a guard of the run with room is one higher.
      expect(judgeRoomChoice(without, model).keep, name).toBe(true);
    }
  }, 180000);
});

describe('a group that takes room clears the painted chord, not the bare rectangle (review blocker 1)', () => {
  it('the banned moves of a room mover reach out by the painted stroke and the pill outline', () => {
    // A vertical chord at x = 100 with a 2 px stroke; a pill of 20 x 10 at x = 110 with an outline of 0.5 px each side.
    const chord = { from: { x: 100, y: 0 }, to: { x: 100, y: 200 }, stroke: 2 };
    const pill = { rect: { x: 110, y: 50, width: 20, height: 10 }, pill: true };
    expect(bannedFor([chord], [pill], false)).toEqual([{ low: -30, high: -10 }]);
    expect(bannedFor([chord], [pill], true)).toEqual([{ low: -31.5, high: -8.5 }]);
    // A pill whose edge stands on the bare chord: clear for the bare rectangle, on the chord for the paint.
    const touching = { rect: { x: 100, y: 50, width: 20, height: 10 }, pill: true };
    const on = (banned: { low: number; high: number }[]): boolean => banned.some(({ low, high }) => low < 0 && high > 0);
    expect(on(bannedFor([chord], [touching], false))).toBe(false);
    expect(on(bannedFor([chord], [touching], true))).toBe(true);
    // The reach is in y too: a chord that ends 1 px above the pill is within its paint.
    const above = { from: { x: 120, y: 0 }, to: { x: 120, y: 49 }, stroke: 2 };
    expect(bannedFor([above], [pill], false)).toEqual([]);
    expect(bannedFor([above], [pill], true)).toHaveLength(1);
  });

  it('every clear x is asked before an x that leaves the group on a chord, nearest first', () => {
    // The mover stands at 100. The chords ban the moves (-30, 40) and (40, 90), so the x (70, 140) and (140, 190).
    const banned = [{ low: -30, high: 40 }, { low: 40, high: 90 }];
    expect(clearFirst([110, 90, 60, 190, 30, 220], 100, banned)).toEqual([60, 190, 30, 220, 110, 90]);
    expect(clearFirst([110, 120], 100, banned)).toEqual([110, 120]);
  });

  it('the row that took room stands on no painted chord, and no scene counter rises', async () => {
    for (const name of [CAP, ANCHOR]) {
      const without = await off(name), model = await run(name);
      expect(roomAsked(model), name).toEqual([]);
      const then = roomGuards(without), now = roomGuards(model);
      for (const key of ROOM_GUARD_KEYS) expect(now[key], `${name} ${key}`).toBeLessThanOrEqual(then[key]);
    }
  }, 180000);
});

describe('two rows of one tier take room together (review blocker 2, R3)', () => {
  const reversed = (text: string): string => {
    const doc = readYaml(text) as { groups: Record<string, unknown> };
    doc.groups = Object.fromEntries(Object.entries(doc.groups).reverse());
    return writeYaml(doc);
  };
  const tally = (model: LayoutModel) => ({ bent: bent(model), width: Math.round(model.canvas!.width), height: Math.round(model.canvas!.height) });

  it('the step gives each row the same place in either enumeration order of the groups', async () => {
    const without = await off(TOGETHER);
    expect(roomAsked(without)).toEqual(['access', 'other']);
    const places = (flip: boolean): Record<string, number> => {
      const json = copy(without);
      json.chordRoom = {};
      if (flip) json.groups = Object.fromEntries(Object.entries(json.groups).reverse());
      stepOverChords(json, undefined);
      return Object.fromEntries(Object.keys(json.groups).sort().map(id => [id, Math.round(json.groups[id]!.bounds!.x * 100) / 100]));
    };
    const forward = places(false);
    expect(places(true)).toEqual(forward);
    // Both rows moved off the chords.
    expect(forward['access']).not.toBe(Math.round(without.groups['access']!.bounds!.x * 100) / 100);
  }, 180000);

  it('the published sheet is the same in either declaration order of the groups, and it is the narrower result', async () => {
    const without = await off(TOGETHER), model = await run(TOGETHER);
    const flipped = await layout(parse(reversed(fixture(TOGETHER))), factories);
    expect(notes(model, CHORD_ROOM_TAKEN)).toHaveLength(1);
    expect(notes(flipped, CHORD_ROOM_TAKEN)).toHaveLength(1);
    expect(bent(model)).toBe(0);
    expect(tally(flipped)).toEqual(tally(model));
    // A first-come allocation published 725 px in the declared order and 427 px in the other. The joint allocation keeps the order whose
    // settled sheet is best by the unified order (0 bent links, 29 crossing pairs, 480 px); it does not reach the 427 px sheet of the review.
    expect(model.canvas!.width).toBeLessThan(without.canvas!.width + 130);
    expect(model.canvas!.width).toBeLessThan(725);
    expect(model.chordRoom!.choice!.groups).toEqual(['access', 'other']);
  }, 180000);
});

describe('the room choice reads the authored width limit and the sheet after its fit (review blocker 3, ADR-0024)', () => {
  it('a met budget is never passed, and an unmet budget is never made worse', () => {
    expect(roomWidthLimit(undefined, 353.93)).toEqual({});
    // The sheet meets the budget after its fit: the limit is the budget, whatever a run before the fit was.
    expect(roomWidthLimit(400, 353.93)).toEqual({ maxWidth: 400 });
    // The sheet misses the budget: the limit is the sheet, so the shortfall cannot grow.
    expect(roomWidthLimit(330, 353.93)).toEqual({ maxWidth: 353.93 });
  });

  it('the judge declines the wider run of the review replay under both budgets', async () => {
    const without = await off(CAP), room = await run(CAP);
    const width = without.canvas!.width;
    expect(room.canvas!.width).toBeGreaterThan(width + 50);
    for (const budget of [width + 40, width - 20]) {
      expect(judgeRoomChoice(without, room, roomWidthLimit(budget, width)), String(budget)).toMatchObject({ keep: false, reason: expect.stringMatching(/past the width limit of/) });
    }
    expect(judgeRoomChoice(without, room, roomWidthLimit(room.canvas!.width, width)).keep).toBe(true);
  }, 180000);
});

describe('one room trial for each layout() call (review blocker 4, R4)', () => {
  it('a default-mode sheet whose growth choice runs both modes makes one room trial, on the sheet it publishes', async () => {
    let rooms = 0, growths = 0;
    roomChoiceTest.beforeTrial = () => { rooms++; };
    growthChoiceTest.beforeTrial = () => { growths++; };
    const model = await layout(parse(fixture(GROWTH)), factories);
    // The growth choice ran its option-off trial: the sheet is laid out twice before the room choice.
    expect(growths).toBe(1);
    expect(rooms).toBe(1);
    expect(notes(model, CHORD_ROOM_TAKEN).length + notes(model, CHORD_ROOM_DECLINED).length + notes(model, CHORD_ROOM_TRIAL_SKIPPED).length).toBe(1);
    expect(() => restoreFinalLayout(serializeLayoutModel(model))).not.toThrow();
  }, 180000);
});

describe('a plain group with no link is a mover of the room rule, on the anchor tier too (review blocker 5)', () => {
  it('the linkless row of the anchor tier is asked, moves whole beside the chords, and every session is straight', async () => {
    const without = await off(LINKLESS), model = await run(LINKLESS);
    expect(selectAnchorTier(without)).toBe(without.groups['access']!.tier);
    expect(without.links.some(link => link.attachments !== undefined && [link.attachments.from.node, link.attachments.to.node].some(id => without.document.nodes[id]!.group === 'access'))).toBe(false);
    expect(roomyGroups(without).has('access')).toBe(true);
    expect(roomAsked(without)).toEqual(['access']);
    expect(bent(without)).toBeGreaterThan(0);
    expect(bent(model)).toBe(0);
    expect(roomAsked(model)).toEqual([]);
    expect(notes(model, CHORD_ROOM_TAKEN).map(note => note.owners)).toEqual([[{ kind: 'group', id: 'access' }]]);
  }, 180000);
});

describe('the published sheet with autoArrange off (review should-fix)', () => {
  it('a free client group takes room: the bent link is straight, the overlay pairs rise under the unified order, and no guard rises', async () => {
    const without = await off(FREE), model = await run(FREE);
    expect(bent(without)).toBe(1);
    expect(bent(model)).toBe(0);
    const choice = model.chordRoom!.choice!;
    // The unified order ranks a bent link above a crossing of two overlay links (owner ruling 2026-10-04): the pairs rise and the run is kept.
    expect(choice.with.crossings).toBeGreaterThan(choice.without.crossings);
    for (const key of ROOM_GUARD_KEYS) expect(choice.guards.with[key], key).toBeLessThanOrEqual(choice.guards.without[key]);
    expect(notes(model, CHORD_ROOM_TAKEN)).toHaveLength(1);
  }, 180000);
});

describe('restore refuses an unfinished or forged room record at the public boundary (review should-fix, R1, R5, R11)', () => {
  const forge = (from: LayoutModel, edit: (json: LayoutModel) => void): string => { const json = copy(from); edit(json); return JSON.stringify(json); };
  const refused = (text: string, why: RegExp): void => { expect(() => restoreFinalLayout(text)).toThrow(why); expect(() => restoreLayoutModel(text)).toThrow(why); };
  const untaken = (json: LayoutModel): void => { json.diagnostics = json.diagnostics.filter(note => note.code !== CHORD_ROOM_TAKEN); };

  it('a final layout with a record that the command did not judge is refused', async () => {
    const model = await run(CAP);
    refused(forge(model, json => { json.chordRoom = {}; untaken(json); }), /chord room record is forged: a final layout whose run with room the command did not judge/);
    refused(forge(model, json => { (json as { chordRoom: unknown }).chordRoom = { '': 123 }; untaken(json); }), /chord room record is forged: the record has an unknown field/);
  }, 180000);

  it('the owners of the choice are matched by id: a missing, a duplicate and an unexpected group are refused by name', async () => {
    const model = await run(TOGETHER);
    const taken = (json: LayoutModel): Diagnostic => json.diagnostics.find(note => note.code === CHORD_ROOM_TAKEN)!;
    expect(model.chordRoom!.choice!.groups).toEqual(['access', 'other']);
    // The order of the owners of the note has no meaning: the reversed list restores.
    expect(() => restoreFinalLayout(forge(model, json => { taken(json).owners = [...taken(json).owners!].reverse(); }))).not.toThrow();
    refused(forge(model, json => { taken(json).owners = [{ kind: 'group', id: 'nonexistent' }]; }), /the taken note names nonexistent, which the choice does not name/);
    refused(forge(model, json => { taken(json).owners = [{ kind: 'group', id: 'access' }]; }), /the taken note does not name other/);
    refused(forge(model, json => { taken(json).owners = [...taken(json).owners!, { kind: 'group', id: 'access' }]; }), /the taken note names access twice/);
    refused(forge(model, json => { json.chordRoom!.choice!.groups = ['access', 'nonexistent']; }), /the choice names the group nonexistent, which the sheet does not have/);
    refused(forge(model, json => { json.chordRoom!.choice!.groups = ['access', 'access']; }), /the choice names the group access twice/);
    // A group the rule may move that did not ask: the note does not name it, so the two lists differ by an id.
    refused(forge(model, json => { json.chordRoom!.choice!.groups = ['access', 'edge', 'other']; }), /the taken note does not name edge/);
    refused(forge(model, json => { json.chordRoom!.choice!.groups = []; }), /the choice names no group/);
  }, 180000);

  it('the guards of the choice are the published sheet\'s, and a guard that rises is refused', async () => {
    const model = await run(CAP);
    refused(forge(model, json => { json.chordRoom!.choice!.guards.with.pillOverPill += 1; json.chordRoom!.choice!.guards.without.pillOverPill += 1; }), /a choice whose guards with the room are not the counts of the published model/);
    refused(forge(model, json => { delete (json.chordRoom!.choice!.guards.with as unknown as Partial<Record<string, number>>)['mixedCrossings']; }), /the guards of the choice are not two sets of counts/);
    refused(forge(model, json => { delete (json.chordRoom!.choice as Partial<Record<string, unknown>>)['guards']; }), /the choice is not its groups, its guards and a with and a without tally/);
  }, 180000);

  it('a layout file with sorted keys restores to the same record', async () => {
    const model = await run(TOGETHER);
    const sort = (value: unknown): unknown => Array.isArray(value) ? value.map(sort)
      : value !== null && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort((value as Record<string, unknown>)[key])])) : value;
    const json = copy(model);
    json.chordRoom = sort(json.chordRoom) as NonNullable<LayoutModel['chordRoom']>;
    expect(restoreFinalLayout(JSON.stringify(json)).chordRoom).toEqual(model.chordRoom);
  }, 180000);
});

describe('the deadline of the room choice follows the growth choice (review should-fix, ADR-0027)', () => {
  it('a budget that runs out when the trial starts publishes the sheet without room, byte for byte, with the named note', async () => {
    let spent = false, trials = 0;
    roomChoiceTest.beforeTrial = () => { trials++; spent = true; };
    const model = await layout(parse(fixture(CAP)), { ...factories, budget: { remainingMs: () => (spent ? 0 : Number.POSITIVE_INFINITY), share: ms => ms } });
    expect(trials).toBe(1);
    expect(model.chordRoom).toBeUndefined();
    expect(notes(model, CHORD_ROOM_TAKEN)).toEqual([]);
    const skipped = notes(model, CHORD_ROOM_TRIAL_SKIPPED);
    expect(skipped.map(note => [note.stage, note.severity, note.owners])).toEqual([['placement', 'info', [{ kind: 'group', id: 'access' }]]]);
    expect(skipped[0]!.message).toMatch(/the trial with room in x decided nothing \(deadline: /);
    expect(skipped[0]!.message).not.toBe(roomSkippedMessage({ code: 'deadline', message: 'the command budget has no time left for the trial' }));
    // The baseline is the published sheet: nothing of the trial is in it.
    const bare = copy(model);
    bare.diagnostics = bare.diagnostics.filter(note => note.code !== CHORD_ROOM_TRIAL_SKIPPED);
    expect(plain(bare)).toBe(plain(await off(CAP)));
    expect(() => restoreFinalLayout(serializeLayoutModel(model))).not.toThrow();
  }, 180000);
});
