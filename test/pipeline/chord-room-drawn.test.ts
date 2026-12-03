import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, render, serializeLayoutModel } from '../../src/index.js';
import { restoreFinalLayout } from '../../src/internal.js';
import type { LayoutModel } from '../../src/index.js';
import type { LayoutOptions } from '../../src/pipeline/index.js';
import { CHORD_ROOM_DECLINED, CHORD_ROOM_TAKEN, CHORD_ROOM_TRIAL_SKIPPED, drawnMixedCrossings, impossibleTally, roomChoiceTest, roomGuards, takenMessage } from '../../src/layout/read/chord-room.js';
import { roomAsked } from '../../src/layout/chord-clear.js';
import { drawnTally, measuredTally } from '../../src/layout/turn-measure.js';
import { mixedCrossings } from '../../src/layout/lift-judge.js';
import { drawnWires, paintedWires } from '../../src/score/model.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

/**
 * The re-check of field-2026-12 ticket 45 (room in x for the straight chord). The guard on the crossings of an overlay link and a routed link
 * reads the wires the sheet draws (`drawnMixedCrossings`): a hidden overlay class draws no wire, and a mesh bus is its painted pieces, not its
 * logical members. The drawn wires come from one function that the renderer reads too (`drawnWires`, R1). Restore refuses a tally of the room
 * record that no run of the document can have (R5).
 */
const factories = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const fixture = (name: string): string => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const WALL = 'a-room-that-crosses-a-routed-link-is-declined';
const HIDDEN = 'a-room-past-hidden-sessions-reads-the-drawn-crossings';
const TWO_HIDDEN = 'a-room-past-two-hidden-sessions-reads-the-drawn-crossings';
const MESH = 'a-mesh-over-two-rows-joins-its-bars-with-one-riser';
const CAP = 'a-row-between-two-tiers-takes-room-in-x-past-the-sheet';
const cache = new Map<string, Promise<LayoutModel>>();
const run = (name: string, extra: LayoutOptions = {}, key = ''): Promise<LayoutModel> => {
  const id = `${name}|${key}`;
  if (!cache.has(id)) cache.set(id, layout(parse(fixture(name)), { ...factories, ...extra }));
  return cache.get(id)!;
};
const off = (name: string): Promise<LayoutModel> => run(name, { testRoomOff: true }, 'off');
const notes = (model: LayoutModel, code: string) => model.diagnostics.filter(note => note.code === code);

describe('the drawn wires are one set for the renderer and the room guard (re-check 1, R1)', () => {
  it('the renderer paints exactly the links, the buses and the trunks of drawnWires', async () => {
    for (const name of [MESH, HIDDEN, WALL]) {
      const model = await off(name), svg = render(model);
      const { links, buses } = drawnWires(model);
      const painted = new Set([...svg.matchAll(/<g class="[^"]*\b(?:link|mesh-bus)\b[^"]*" data-id="([^"]+)"/g)].map(match => match[1]!));
      expect([...painted].sort(), name).toEqual([...links.map(link => link.id), ...buses.map(bus => bus.id)].sort());
    }
  }, 180000);

  it('a hidden overlay class draws no wire, and a mesh bus is its painted pieces', async () => {
    const hidden = await off(HIDDEN);
    expect(paintedWires(hidden).filter(wire => wire.layer === 'overlay')).toEqual([]);
    const mesh = await off(MESH), wires = paintedWires(mesh);
    const members = new Set(mesh.links.filter(link => link.meshBus !== undefined).map(link => link.id));
    expect(members.size).toBeGreaterThan(0);
    expect(wires.some(wire => members.has(wire.id))).toBe(false);
    expect(wires.filter(wire => wire.id.startsWith('mesh-bus')).length).toBe((mesh.meshBuses ?? []).length);
  }, 180000);

  it('the mesh fixture counts the crossings of its routed wires with the painted buses, not with the logical members', async () => {
    const mesh = await off(MESH);
    // The stored paths of the 15 logical members cross the routed links many times; the painted bar, stubs and riser cross them 5 times.
    expect(mixedCrossings(mesh)).toBeGreaterThan(drawnMixedCrossings(mesh));
    expect(drawnMixedCrossings(mesh)).toBe(5);
    expect(roomGuards(mesh).mixedCrossings).toBe(5);
  }, 180000);
});

describe('the room judge reads the drawn crossings (re-check 1)', () => {
  it('with every session hidden no drawn chord asks for room: no trial, and the sheet is the one without room', async () => {
    let trials = 0;
    roomChoiceTest.beforeTrial = () => { trials++; };
    let model: LayoutModel;
    try { model = await layout(parse(fixture(HIDDEN)), factories); } finally { delete roomChoiceTest.beforeTrial; }
    const without = await off(HIDDEN);
    expect(trials).toBe(0);
    expect(roomAsked(without)).toEqual([]);
    expect(drawnMixedCrossings(model)).toBe(0);
    // The hidden sessions bend; the drawn tally does not count them, so no room is bought for them.
    expect(measuredTally(model)!.overlay.bent).toBeGreaterThan(0);
    expect(drawnTally(model)!.overlay.bent).toBe(0);
    for (const code of [CHORD_ROOM_TAKEN, CHORD_ROOM_DECLINED, CHORD_ROOM_TRIAL_SKIPPED]) expect(notes(model, code), code).toEqual([]);
    expect(model.canvas!.width).toBe(without.canvas!.width);
    const visible = await run(WALL);
    expect(notes(visible, CHORD_ROOM_DECLINED).map(note => note.message)).toEqual([expect.stringMatching(/crossings of an overlay link and a routed link rises/)]);
  }, 180000);

  it('with the two crossing sessions hidden the guard reads the drawn wires only', async () => {
    const without = await off(TWO_HIDDEN), model = await run(TWO_HIDDEN);
    const choice = model.chordRoom?.choice;
    expect(drawnMixedCrossings(without)).toBe(0);
    expect(drawnMixedCrossings(model)).toBe(0);
    for (const note of notes(model, CHORD_ROOM_DECLINED)) expect(note.message).not.toMatch(/crossings of an overlay link and a routed link/);
    // The judge and the record read the drawn tally: the two hidden sessions are not in it.
    expect(drawnTally(without)!.overlay.bent).toBeLessThan(measuredTally(without)!.overlay.bent);
    if (choice !== undefined) {
      expect(choice.guards.with.mixedCrossings).toBe(0);
      expect(choice.without).toEqual(drawnTally(without));
      expect(choice.with).toEqual(drawnTally(model));
    }
  }, 180000);
});

describe('restore refuses a room tally no run of the document can have (re-check 1, R5)', () => {
  const forge = (from: LayoutModel, edit: (json: LayoutModel) => void): string => {
    const json = JSON.parse(serializeLayoutModel(from)) as LayoutModel;
    edit(json);
    // The taken note names the forged tallies, so only the tally check can refuse the file.
    const choice = json.chordRoom!.choice!;
    json.diagnostics.find(note => note.code === CHORD_ROOM_TAKEN)!.message = takenMessage({ without: choice.without, with: choice.with });
    return JSON.stringify(json);
  };

  it('reads the tallies against the links of the document and against their own turns', () => {
    const links = [...Array(3)].map((_, i) => ({ id: `o${i}`, layer: 'overlay' })).concat([{ id: 'r0', layer: 'routed' }]) as unknown as LayoutModel['links'];
    const tally = (overlay: { bent: number; turns: number }, routed = { bent: 0, turns: 0 }) => ({ overlay, routed, crossings: 0 });
    expect(impossibleTally({ links }, tally({ bent: 3, turns: 6 }, { bent: 1, turns: 2 }), 'without')).toBeUndefined();
    expect(impossibleTally({ links }, tally({ bent: 4, turns: 8 }), 'without')).toBe('the without tally has 4 bent overlay links, and the sheet has 3 overlay links');
    expect(impossibleTally({ links }, tally({ bent: 2, turns: 1 }), 'without')).toBe('the without tally has 2 bent overlay links and only 1 overlay turns');
    expect(impossibleTally({ links }, tally({ bent: 0, turns: 2 }), 'with')).toBe('the with tally has 2 overlay turns and no bent overlay link');
  });

  it('a published record with an impossible without tally or guard is refused by name', async () => {
    const model = await run(CAP);
    expect(model.chordRoom?.choice).toBeDefined();
    expect(() => restoreFinalLayout(serializeLayoutModel(model))).not.toThrow();
    const overlays = model.links.filter(link => link.layer === 'overlay').length;
    expect(() => restoreFinalLayout(forge(model, json => { json.chordRoom!.choice!.without.overlay.bent = 1000; json.chordRoom!.choice!.without.overlay.turns = 2000; })))
      .toThrow(`chord room record is forged: the without tally has 1000 bent overlay links, and the sheet has ${overlays} overlay links`);
    const turns = model.chordRoom!.choice!.without.overlay.turns;
    expect(() => restoreFinalLayout(forge(model, json => { json.chordRoom!.choice!.without.overlay.bent = turns + 1; })))
      .toThrow(/the without tally has \d+ bent overlay links( and only \d+ overlay turns|, and the sheet has)/);
    expect(() => restoreFinalLayout(forge(model, json => { json.chordRoom!.choice!.guards.without.nodeOutsideFrame = 1000; })))
      .toThrow(/the without guards count 1000 nodes outside their frame, and the sheet has \d+ nodes/);
  }, 180000);
});
