import { describe, expect, it } from 'vitest';
import { measureWrapClearance } from './row-wrap-oracle.js';
import type { OracleUnit } from './row-wrap-oracle.js';

function row(count: number, stroke?: number): OracleUnit[] {
  return Array.from({ length: count }, () => ({
    body: { rect: { x: 0, y: 0, width: 110, height: 40 }, stroke: 1.5 },
    pills: [],
    anchors: stroke === undefined ? [] : [{ x: 94, y: 0, side: 'top', stroke }],
  }));
}

describe('row wrap clearance oracle', () => {
  it('finds a stem 0.5 px too close to a foreign body', () => {
    const units = row(4, 1.5);
    const placement = [
      { left: 0, top: 0, line: 1 },
      { left: 27.5, top: 61.5, line: 2 },
      { left: 133, top: 0, line: 1 },
      { left: 160.5, top: 61.5, line: 2 },
    ];
    expect(measureWrapClearance(units, placement, [0, 0, 21.5, 21.5])).toEqual([]);
    placement[2]!.left -= 0.5;
    expect(measureWrapClearance(units, placement, [0, 0, 21.5, 21.5])).toContainEqual(
      { kind: 'body', units: [1, 2], distance: 11, required: 11.5 },
    );
  });

  it('finds two stroke-36 stems 0.5 px too close', () => {
    const units = row(3, 36);
    const placement = [
      { left: 0, top: 0, line: 1 },
      { left: 46, top: 61.5, line: 2 },
      { left: 92, top: 123, line: 3 },
    ];
    expect(measureWrapClearance(units, placement, [0, 0, 0])).toEqual([]);
    placement[1]!.left -= 0.5;
    expect(measureWrapClearance(units, placement, [0, 0, 0])).toEqual([
      { kind: 'stems', units: [0, 1], distance: 45.5, required: 46 },
    ]);
  });

  it('finds close endpoints on disjoint stem ranges', () => {
    const units = row(2);
    units[0]!.anchors = [{ x: 94, y: 0, side: 'top', stroke: 45 }];
    units[1]!.anchors = [{ x: 16, y: 40, side: 'bottom', stroke: 45 }];
    const placement = [{ left: 0, top: 101.25, line: 1 }, { left: 133, top: 61.5, line: 1 }];
    expect(measureWrapClearance(units, placement, [0, 21.5])).toEqual([]);
    placement[1]!.left -= 0.5;
    expect(measureWrapClearance(units, placement, [0, 21.5])).toContainEqual({
      kind: 'stems', units: [0, 1], distance: Math.hypot(54.5, 0.25), required: 55,
    });
  });

  it('finds two neighbours of one line 0.5 px too close', () => {
    const units = row(3);
    const placement = [
      { left: 0, top: 0, line: 1 },
      { left: 0, top: 61.5, line: 2 },
      { left: 131.5, top: 0, line: 1 },
    ];
    expect(measureWrapClearance(units, placement, [0, 0, 21.5])).toEqual([]);
    placement[2]!.left -= 0.5;
    expect(measureWrapClearance(units, placement, [0, 0, 21.5])).toEqual([
      { kind: 'row-gap', units: [0, 2], distance: 21, required: 21.5 },
    ]);
  });

  it('measures a finite stem against a pill and takes both strokes off', () => {
    const [upper, lower] = row(2, 1.5);
    const units = [{ ...upper!, anchors: [], pills: [
      { rect: { x: 109, y: 14, width: 13, height: 12 }, stroke: 1 },
    ] }, lower!];
    const placement = [{ left: 0, top: 0, line: 1 }, { left: 29.25, top: 61.5, line: 2 }];
    expect(measureWrapClearance(units, placement, [0, 0])).toEqual([]);
    placement[1]!.left -= 0.5;
    expect(measureWrapClearance(units, placement, [0, 0])).toEqual([
      { kind: 'pill', units: [1, 0], distance: 0.75, required: 1.25 },
    ]);
    placement[1]!.top = -61.5;
    expect(measureWrapClearance(units, placement, [0, 0])).toEqual([]);
  });

  it('skips an overlay pill in the routed stem corridor', () => {
    const [upper, lower] = row(2, 1.5);
    const overlay = { rect: { x: 109, y: 14, width: 13, height: 12 }, stroke: 1, layer: 'overlay' as const };
    const units = [{ ...upper!, anchors: [], pills: [overlay] }, lower!];
    const placement = [{ left: 0, top: 0, line: 1 }, { left: 28.75, top: 61.5, line: 2 }];
    expect(measureWrapClearance(units, placement, [0, 0])).toEqual([]);
  });
});
