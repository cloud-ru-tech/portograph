import { describe, expect, it } from 'vitest';
import { EPS } from '../../src/geometry/planar.js';
import { chooseLines, installedWrapFault, wrapFill, wrapLinesY, wrapPlan } from '../../src/layout/row-wrap.js';
import type { WrapPlanInput, WrapPlanResult, WrapPort, WrapUnit } from '../../src/layout/row-wrap.js';
import { createLayoutModel } from '../../src/model/model.js';
import { parallelClearance } from '../../src/score/gates.js';
import type { Segment } from '../../src/score/model.js';
import { measureWrapClearance } from './row-wrap-oracle.js';
import type { OracleAnchor, OracleUnit } from './row-wrap-oracle.js';

const NODE_GAP = 21.5;

function cluster(offsets: readonly number[], stroke = 1.5, node = 'leaf'): WrapPort[] {
  return offsets.map((offset, index) => ({ offset, stroke, node, link: `${node}-${index + 1}` }));
}

function unit(width: number, extra: Partial<WrapUnit> = {}): WrapUnit {
  return {
    width, height: 40, baselineTop: 0, lo: -11.5, hi: width + 11.5,
    up: [], down: [], topReach: 0, bottomReach: 0, ...extra,
  };
}

function row(units: readonly WrapUnit[], lines: number): WrapPlanInput {
  return {
    units, lines,
    nodeGaps: units.map(() => units.map(() => NODE_GAP)),
    rowGaps: units.map(() => NODE_GAP),
  };
}

function repeated(count: number, sample: WrapUnit): WrapUnit[] {
  return Array.from({ length: count }, () => sample);
}

function equal(width: number, upCount: number, pitch = 12): WrapUnit {
  const inset = 10 + pitch / 2;
  const offsets = Array.from({ length: upCount }, (_, at) => width - inset - (upCount - 1 - at) * pitch);
  return unit(width, { up: cluster(offsets) });
}

function expectPlan(input: WrapPlanInput) {
  const plan = wrapPlan(input);
  if (plan.state !== 'placed') throw new Error(JSON.stringify(plan));
  // The row order is an input. Reversing the declarations within each face keeps that order.
  const reversed = input.units.map(item => ({ ...item, up: [...item.up].reverse(), down: [...item.down].reverse() }));
  expect(wrapPlan({ ...input, units: reversed })).toEqual(plan);
  return plan;
}

it('names the pill when a foreign stem clears the body but not its pill', () => {
  const port = 'port:["lower",false,"west",1]';
  const pill = { port, rect: { x: -30, y: 10, width: 4, height: 8 }, stroke: 1.5 };
  const input = row([unit(40, { down: cluster([20]) }), unit(40, { pills: [pill] })], 2);
  const boxes = [{ x: 0, y: 0, width: 40, height: 40 }, { x: 48, y: 80, width: 40, height: 40 }];
  expect(installedWrapFault(input, boxes, { x: 0, y: 0, width: 88, height: 120 })).toMatchObject({
    reason: 'stem-blocked', blocker: 1, pill: port, distance: 0,
  });
});

it('keeps the whole draft when the period cannot clear a stem', () => {
  // At this width a quarter-pixel retry cannot change the measured stem distance.
  const plan = wrapPlan(row([unit(2 ** 55), unit(110, { up: cluster([94]) }), unit(80)], 2));
  expect(plan).toMatchObject({
    state: 'refused', reason: 'stem-blocked', unit: 1, blocker: 0,
    candidate: { offsets: [expect.any(Number), expect.any(Number), expect.any(Number)], tops: [0, 61.5, 0] },
  });
});

describe('row wrap fill', () => {
  it.each([
    { count: 6, key: 4, lines: [1, 2, 3, 4, 1, 2], periods: [1, 1, 1, 1, 2, 2], lineCount: 4 },
    { count: 5, key: 4, lines: [1, 2, 3, 4, 1], periods: [1, 1, 1, 1, 2], lineCount: 4 },
    { count: 3, key: 4, lines: [1, 2, 3], periods: [1, 1, 1], lineCount: 3 },
    { count: 7, key: 8, lines: [1, 2, 3, 4, 5, 6, 7], periods: [1, 1, 1, 1, 1, 1, 1], lineCount: 7 },
  ])('fills $count units with the key $key', ({ count, key, lines, periods, lineCount }) => {
    expect(wrapFill(count, key)).toEqual({
      lineCount, positions: lines.map((line, at) => ({ line, period: periods[at] })),
    });
  });
});

describe('row wrap lines in y', () => {
  it.each([
    { baselines: [0, 0, 20, 0], lines: 2, translations: [0, 81.5], tops: [0, 81.5, 20, 81.5] },
    { baselines: [0, 0, 0, 0], lines: 2, translations: [0, 61.5], tops: [0, 61.5, 0, 61.5] },
    { baselines: [0, 0, 0, 0, 0, 0], lines: 3, translations: [0, 61.5, 123], tops: [0, 61.5, 123, 0, 61.5, 123] },
  ])('keeps the baseline tops $baselines on $lines lines', ({ baselines, lines, translations, tops }) => {
    const units = baselines.map(baselineTop => unit(110, { baselineTop }));
    expect(wrapLinesY(units, wrapFill(units.length, lines), NODE_GAP)).toEqual({ translations, tops });
    expect(expectPlan(row(units, lines))).toMatchObject({ translations, tops });
  });

  it('uses the greatest node gap and the facing pill reaches of the two lines', () => {
    const units = [
      unit(110, { baselineTop: 5, bottomReach: 7 }),
      unit(110, { baselineTop: 10, topReach: 12 }),
      unit(110, { bottomReach: 12 }),
      unit(110, { baselineTop: 20, topReach: 4 }),
    ];
    const input = {
      ...row(units, 2),
      nodeGaps: [[0, 21.5, 21.5, 24.5], [0, 0, 21.5, 21.5], [0, 0, 0, 21.5], []],
    };
    const result = { translations: [0, 83.5], tops: [5, 93.5, 0, 103.5] };
    expect(wrapLinesY(units, wrapFill(units.length, 2), 24.5)).toEqual(result);
    expect(expectPlan(input)).toMatchObject({ ...result, envelope: { x: 0, y: 0, width: 244.5, height: 143.5 } });
  });
});

describe('row wrap sweep', () => {
  it.each([
    { widths: [100, 400, 100], lines: 2, offsets: [0, 0, 421.5], envelope: 521.5 },
    { widths: [100, 100, 400, 400, 100, 100], lines: 2, offsets: [0, 0, 121.5, 121.5, 543, 543], envelope: 643 },
    { widths: [100, 100, 400, 400, 100, 100], lines: 3, offsets: [0, 0, 0, 421.5, 421.5, 421.5], envelope: 821.5 },
  ])('stands the unlinked widths $widths at common columns on $lines lines', ({ widths, lines, offsets, envelope }) => {
    const plan = expectPlan(row(widths.map(width => unit(width)), lines));
    expect(plan.offsets).toEqual(offsets);
    expect(plan.envelope.width).toBe(envelope);
  });

  it('uses both kinds of measured gap when moving a whole period', () => {
    const input = row([100, 400, 100, 100, 100, 100].map(width => unit(width)), 2);
    const nodeGaps = input.nodeGaps.map(gaps => [...gaps]);
    nodeGaps[1]![2] = 45;
    expect(expectPlan({ ...input, nodeGaps, rowGaps: [0, 0, 33, 21.5, 50, 21.5] }).offsets)
      .toEqual([0, 0, 445, 445, 595, 595]);
  });

  it('includes a preceding period in the envelope when the last unit ends earlier', () => {
    const sample = unit(130, { up: cluster([22.5]) });
    const plan = expectPlan(row(repeated(3, sample), 2));
    expect(plan.offsets).toEqual([0, 119, 153]);
    // Let the last unit's width fall while its cluster stays still.
    const short = expectPlan(row([sample, sample, unit(50, { up: cluster([22.5]) })], 2));
    expect(short.offsets).toEqual([0, 119, 153]);
    expect(short.envelope.width).toBe(249);
  });

  it.each([
    { ends: 1, offsets: [0, 27.5, 133, 160.5] },
    { ends: 4, offsets: [0, 63.5, 169, 232.5] },
  ])('stands an echelon with $ends up ends per unit', ({ ends, offsets }) => {
    expect(expectPlan(row(repeated(4, equal(110, ends)), 2)).offsets).toEqual(offsets);
  });

  it('stands an echelon with two ends each way', () => {
    const sample = unit(110, { up: cluster([82, 94]), down: cluster([16, 28]) });
    expect(expectPlan(row(repeated(4, sample), 2)).offsets).toEqual([0, 39.5, 145, 184.5]);
  });

  it('lets a wide unit stand directly under the unit before it', () => {
    const units = [110, 110, 300, 110, 110, 110].map(width => equal(width, 1));
    const plan = expectPlan(row(units, 3));
    expect(plan.offsets).toEqual([0, 27.5, 27.5, 323, 350.5, 378]);
    expect(plan.envelope.width).toBe(488);
  });

  it.each([94, 92.75])('reserves 46 px between two stroke-36 stems at offset %s', offset => {
    const sample = unit(110, { lo: -28.75, hi: 138.75, up: cluster([offset], 36) });
    const plan = expectPlan(row(repeated(3, sample), 3));
    expect(plan.offsets).toEqual([0, 46, 92]);
    const bodyStep = sample.hi - offset;
    expect([0, bodyStep, 2 * bodyStep]).toEqual(offset === 94 ? [0, 44.75, 89.5] : [0, 46, 92]);
    expect(bodyStep - 36).toBe(offset === 94 ? 8.75 : 10);
  });

  it.each([
    { face: 'a skipped port', up: [70, 94], down: [], hi: 121.5, offsets: [0, 51.5, 157, 208.5] },
    { face: 'an inset of 30 px', up: [80], down: [], hi: 121.5, offsets: [0, 41.5, 133, 174.5] },
    { face: 'unequal pitches', up: [82, 94], down: [17.5, 47.5], hi: 121.5, offsets: [0, 59, 164.5, 223.5] },
    { face: 'a lateral pill', up: [94], down: [], hi: 135.25, offsets: [0, 41.25, 146.75, 188] },
  ])('uses the measured offsets for $face', ({ up, down, hi, offsets }) => {
    const sample = unit(110, { hi, up: cluster(up), down: cluster(down) });
    expect(expectPlan(row(repeated(4, sample), 2)).offsets).toEqual(offsets);
  });

  it.each(['up', 'down'] as const)('refuses inadequate %s face pitch with both links', direction => {
    const ports = cluster([82, 94], 3);
    const result = {
      state: 'refused', reason: 'face-pitch', unit: 0, side: direction === 'up' ? 'top' : 'bottom',
      ports, pitch: 12, requiredPitch: 13,
    };
    expect(wrapPlan(row([unit(110, { [direction]: ports }), unit(110)], 2))).toEqual(result);
    expect(wrapPlan(row([unit(110, { [direction]: [...ports].reverse() }), unit(110)], 2))).toEqual(result);
  });

  it('leaves the measured input in its original order', () => {
    const sample = unit(110, { up: cluster([94, 70, 82]) });
    const input = row(repeated(4, sample), 2);
    const snapshot = structuredClone(input);
    Object.freeze(sample.up);
    expect(expectPlan(input).offsets).toEqual([0, 51.5, 157, 208.5]);
    expect(input).toEqual(snapshot);
  });

  it.each([{ pitch: 12, stroke: 1.5 }, { pitch: 13, stroke: 3 }])('keeps a $pitch px face pitch at stroke $stroke', ({ pitch, stroke }) => {
    const sample = unit(110, { up: cluster([94 - pitch, 94], stroke) });
    expect(expectPlan(row(repeated(2, sample), 2)).state).toBe('placed');
  });

  it.each([
    { lines: 2, offsets: [0, 119, 153, 272], width: 402 },
    { lines: 4, offsets: [0, 119, 238, 357], width: 487 },
  ])('uses the actual inset even when $lines lines give width $width', ({ lines, offsets, width }) => {
    const plan = expectPlan(row(repeated(4, unit(130, { up: cluster([22.5]) })), lines));
    expect(plan.offsets).toEqual(offsets);
    expect(plan.envelope.width).toBe(width);
  });
});

const singleWidths = [
  { label: 'four uplinks', sample: equal(110, 4), widths: [6088.5, 5332.5, 5080.5, 4954.5, 4618.5] },
  { label: 'one uplink', sample: equal(110, 1), widths: [4792.5, 3388.5, 2920.5, 2686.5, 2062.5] },
  { label: 'two bundles', sample: equal(110, 4, 17.5), widths: [6685.25, 6325.25, 6205.25, 6145.25, 5985.25] },
  { label: 'one bundle', sample: equal(110, 2, 17.5), widths: [5425.25, 4435.25, 4105.25, 3940.25] },
  { label: 'overlay', sample: equal(110, 0), widths: [4712.5, 2345.5, 1556.5, 1162, 110] },
];

function framedDuo(ends: number): WrapUnit {
  const bodyWidth = 110, strip = 21.5, padding = 10;
  const west = equal(bodyWidth, ends).up.map(port => ({ ...port, offset: port.offset + padding }));
  const east = west.map(port => ({ ...port, node: 'right-leaf', link: `right-${port.link}`, offset: port.offset + bodyWidth + strip }));
  return unit(2 * (bodyWidth + padding) + strip, { up: [...west, ...east] });
}

describe('the width tables', () => {
  it.each([
    ...singleWidths.map(entry => ({ ...entry, count: 72, oneLine: 9446.5 })),
    { label: 'duos with four uplinks each', sample: framedDuo(4), count: 36, oneLine: 10166.5, widths: [8150.5, 7772.5, 7646.5, 7604.5] },
    { label: 'duos with one uplink each', sample: framedDuo(1), count: 36, oneLine: 10166.5, widths: [7502.5, 6800.5, 6566.5, 6488.5] },
    { label: 'duos with overlay', sample: framedDuo(0), count: 36, oneLine: 10166.5, widths: [5072.5, 2525.5, 1676.5, 1393.5] },
  ])('gives the table widths for $label', ({ count, oneLine, sample, widths }) => {
    expect(count * sample.width + (count - 1) * NODE_GAP).toBe(oneLine);
    for (const [at, width] of widths.entries()) {
      const lines = [2, 4, 6, 8, count][at]!;
      expect(expectPlan(row(repeated(count, sample), lines)).envelope.width, `${lines} lines`).toBe(width);
    }
  });

  it('uses the bundle pitch and inset for four uplinks', () => {
    const plan = expectPlan(row(repeated(4, equal(110, 4, 17.5)), 2));
    expect(plan.offsets).toEqual([0, 82.75, 185.5, 268.25]);
  });

  it('keeps the named top pills above each line', () => {
    const named = { ...equal(110, 4, 15), topReach: 12 };
    const plan = expectPlan(row(repeated(72, named), 8));
    expect(plan.envelope.width).toBe(5604);
    expect(plan.translations[1]).toBe(73.5);
  });

  it.each([
    { ends: 1, slant: 192.5, width: 646.5 },
    { ends: 4, slant: 444.5 },
    { ends: 2, width: 742.5 },
  ])('reproduces the sketches and slant for $ends uplinks', ({ ends, slant, width }) => {
    if (slant !== undefined) expect(expectPlan(row(repeated(72, equal(110, ends)), 8)).offsets[7]).toBe(slant);
    if (width !== undefined) expect(expectPlan(row(repeated(12, equal(110, ends)), 3)).envelope.width).toBe(width);
  });

  it.each([
    { ends: 1, pitch: 12 },
    { ends: 4, pitch: 12 },
    { ends: 4, pitch: 17.5 },
    { ends: 2, pitch: 17.5 },
  ])('agrees with the closed forms for $ends ports at pitch $pitch', ({ ends, pitch }) => {
    const width = 110;
    const inset = 10 + pitch / 2;
    const shift = inset + (ends - 1) * pitch + 11.5;
    const sample = equal(width, ends, pitch);
    for (const count of [72, 70, 7]) for (const key of [2, 3, 4, 6, 8]) {
      const lines = Math.min(count, key);
      const periods = Math.ceil(count / lines);
      const last = count - (periods - 1) * lines;
      const step = Math.max((lines - 1) * shift + width + 11.5 - inset, width + NODE_GAP);
      const lastRight = (periods - 1) * step + (last - 1) * shift + width;
      const precedingRight = periods > 1 ? (periods - 2) * step + (lines - 1) * shift + width : 0;
      const actual = expectPlan(row(repeated(count, sample), key)).envelope.width;
      expect(actual, `${count} units, ${key} lines`).toBe(Math.max(lastRight, precedingRight));
      expect(actual).toBe(width + (count - 1) * shift + (periods - 1) * (width - inset + 11.5 - shift));
    }
  });
});

describe('auto line count', () => {
  it.each([
    { widths: [900, 600, 650, 500], allowance: 620, lines: 2 },
    { widths: [900, 700, 720, 500], allowance: 550, lines: 4 },
    { widths: [1000, 700, 600, 560, 555], allowance: 100, lines: 3 },
    { widths: [1000, 928.5], allowance: 100, lines: 1 },
    { widths: [1000, 700, 700, 300], allowance: 100, lines: 2 },
    { widths: [1000, 700, 750, 300], allowance: 100, lines: 2 },
    { widths: [300], allowance: 100, lines: 1 },
    { widths: [620, 550], allowance: 620, lines: 1 },
    { widths: [1000, 800], allowance: 100, lines: 2 },
  ])('chooses $lines lines for widths $widths with an allowance of $allowance', ({ widths, allowance, lines }) => {
    const heights = [90, 161.5, 233, 304.5, 376];
    const [first, ...later] = widths.map((width, at) => ({ width, height: heights[at]! }));
    expect(chooseLines([undefined, first!, ...later], allowance)).toBe(lines);
  });

  it('takes a narrower-height box on a width plateau', () => {
    expect(chooseLines([
      undefined, { width: 544.5, height: 240 }, { width: 281.5, height: 461.5 },
      { width: 281.5, height: 363 }, { width: 150, height: 584.5 },
    ], 100)).toBe(3);
  });
});

function positions(plan: ReturnType<typeof expectPlan>) {
  return plan.positions.map(({ line }, at) => ({ line, left: plan.offsets[at]!, top: plan.tops[at]! }));
}

function g6StemFaults(raw: readonly OracleUnit[], placed: ReturnType<typeof positions>): string[] {
  const top = Math.min(...placed.map(item => item.top)) - 100;
  const bottom = Math.max(...raw.map(({ body }, at) => placed[at]!.top + body.rect.height)) + 100;
  const model = createLayoutModel({ portograph: 2, profile: 'network', groups: {}, nodes: {}, links: [] });
  const stems: Segment[] = raw.flatMap(({ anchors }, at) => anchors.map(({ x, y, side, stroke }, anchor) => {
    const id = `stem-${at}-${anchor}`, owner = { kind: 'link' as const, id };
    const from = { x: placed[at]!.left + x, y: placed[at]!.top + y };
    const link = { id, owner, sourceIndex: anchor, from: { group: `unit-${at}` }, to: { group: `feed-${id}` } };
    return { link, index: 0, stroke, segment: { owner, from, to: { x: from.x, y: side === 'top' ? top : bottom } } };
  }));
  model.links = stems.map(stem => stem.link);
  const faults: string[] = [];
  parallelClearance(model, stems, (_gate, code) => faults.push(code));
  return faults;
}

describe('finite stem clearance', () => {
  const fiveWidths = [50, 110, 50, 50, 110];
  const pill = { rect: { x: -40, y: 14.5, width: 80, height: 11 }, stroke: 1 };
  it.each([
    { name: 'same-line lateral pill', widths: fiveWidths, lines: 3, tops: [0, 20, 0, 0, 0], stroke: 36,
      up: 1, pillAt: 4, rowGap: 40.5, offsets: [0, 0, 0, 152.5, 152.5] },
    { name: 'same-line body', widths: [110, 50, 110], lines: 2, tops: [0, 0, 0], stroke: 54,
      up: 0, offsets: [0, 0, 131.75] },
    { name: 'overlapping opposite stems', widths: fiveWidths, lines: 3, tops: [0, 50, 0, 0, 0], stroke: 45,
      up: 1, down: 4, offsets: [0, 0, 0, 133, 133] },
    { name: 'disjoint opposite stems', widths: fiveWidths, lines: 3, tops: [0, 39.75, 0, 0, 0], stroke: 45,
      up: 1, down: 4, offsets: [0, 0, 0, 133, 133] },
    { name: 'body behind a stem endpoint', widths: [50, 110, 110], lines: 3, tops: [0, 0, 0], stroke: 108,
      up: 1, offsets: [0, 20.75, 135.25] },
  ])('clears the $name', ({ widths, lines, tops, stroke, up, down, pillAt, rowGap, offsets }) => {
    const raw: OracleUnit[] = widths.map((width, at) => ({
      body: { rect: { x: 0, y: 0, width, height: 40 }, stroke: 1.5 },
      pills: at === pillAt ? [pill] : [],
      anchors: at === up ? [{ x: 94, y: 0, side: 'top', stroke }]
        : at === down ? [{ x: 16, y: 40, side: 'bottom', stroke }] : [],
    }));
    const reach = 10 + (1.5 + stroke) / 2;
    const units = raw.map(({ body, pills }, at) => ({
      ...unit(body.rect.width, {
        baselineTop: tops[at]!, lo: at === pillAt ? -58.5 : -reach, hi: body.rect.width + reach,
        up: at === up ? cluster([94], stroke) : [], down: at === down ? cluster([16], stroke) : [],
      }),
      bodyStroke: body.stroke, pills,
    }));
    const input = row(units, lines);
    const rowGaps = input.rowGaps.map((gap, at) => at === pillAt ? rowGap! : gap);
    const plan = expectPlan({ ...input, rowGaps });
    expect(plan.offsets).toEqual(offsets);
    expect(measureWrapClearance(raw, positions(plan), rowGaps)).toEqual([]);
  });

  it('keeps the order within each period and each line', () => {
    const units = [104, 104, 104, 260].map((width, at) => unit(width, {
      down: at === 2 ? [] : cluster([width - 16]),
    }));
    expect(expectPlan(row(units, 3)).offsets).toEqual([0, 99.5, 199, 125.5]);
  });

  it('refuses two stems that cannot clear each other within one unit', () => {
    const up = cluster([34], 36, 'up');
    const down = cluster([16], 36, 'down');
    expect(wrapPlan(row([unit(50), unit(50, { up, down, lo: -28.75, hi: 78.75 }), unit(50)], 3))).toEqual({
      state: 'refused', reason: 'stem-pair', unit: 1, faces: ['top', 'bottom'],
      ports: [up[0], down[0]], distance: Math.hypot(18, 40), requiredDistance: 46,
    });
  });

  it('uses the shorter member’s anchor y in a pair of different heights', () => {
    const widths = [50, 110, 50, 50, 241.5];
    const heights = [40, 40, 40, 40, 100];
    const up = cluster([94], 45, 'upper');
    const down = cluster([16], 45, 'short-member').map(port => ({ ...port, y: 40 }));
    const units = widths.map((width, at) => unit(width, {
      height: heights[at]!, baselineTop: at === 1 ? 40 : 0, lo: -33.25, hi: width + 33.25,
      up: at === 1 ? up : [], down: at === 4 ? down : [],
    }));
    const input = row(units, 3);
    const plan = expectPlan(input);
    expect(plan.offsets).toEqual([0, 0, 0, 133, 133]);
    const raw: OracleUnit[] = widths.map((width, at) => ({
      body: { rect: { x: 0, y: 0, width, height: heights[at]! }, stroke: 1.5 },
      pills: [],
      anchors: at === 1 ? [{ x: 94, y: 0, side: 'top', stroke: 45 }]
        : at === 4 ? [{ x: 16, y: 40, side: 'bottom', stroke: 45 }] : [],
    }));
    expect(measureWrapClearance(raw, positions(plan), input.rowGaps)).toEqual([]);
  });

  it.each([
    { height: 53.48, stroke: 128.46, offset: 0 },
    { height: 40.3, stroke: 112.4, offset: 119.75 },
    { height: 53.48, stroke: 128.46 + 4 * EPS, offset: 94.25 },
    { height: 40.3, stroke: 112.4 + 4 * EPS, offset: 120 },
  ])('tests the clearance candidate at height $height and stroke $stroke', ({ height, stroke, offset }) => {
    const reach = 10 + (1.5 + stroke) / 2;
    const units = [unit(110, { height, up: cluster([94], stroke), lo: -reach, hi: 110 + reach }),
      unit(110, { lo: -reach, hi: 110 + reach })];
    expect(expectPlan(row(units, 2)).offsets).toEqual([0, offset]);
  });

  it('keeps the period compact when fractional baselines meet the vertical clearance', () => {
    const units = [0.01, 0, 3.26].map((baselineTop, at) => unit(110, {
      baselineTop, lo: -64.75, hi: 174.75, up: at === 0 ? cluster([94], 108) : [],
    }));
    expect(expectPlan(row(units, 2)).offsets).toEqual([0, 0, 158.75]);
  });

  it('uses the measured row gap beside an overlay pill', () => {
    const overlay = { ...pill, layer: 'overlay' as const };
    const units = fiveWidths.map((width, at) => ({
      ...unit(width, {
        baselineTop: at === 1 ? 20 : 0, lo: -28.75, hi: width + 28.75,
        up: at === 1 ? cluster([94], 36) : [],
      }),
      pills: at === 4 ? [overlay] : [],
    }));
    const input = { ...row(units, 3), rowGaps: [0, 0, 0, 21.5, 40.5] };
    expect(expectPlan(input).offsets).toEqual([0, 0, 0, 150.5, 150.5]);
  });

  it.each([
    { height: 45.99999989, refused: true },
    { height: 45.9999999, refused: true },
    { height: 45.99999991, refused: false },
  ])('agrees with G6 at centre distance $height', ({ height, refused }) => {
    const up = cluster([88], 36, 'top-stem');
    const down = cluster([88], 36, 'bottom-stem');
    const units = [unit(104, { height, up, down, lo: -28.75, hi: 132.75 }),
      unit(110, { lo: -28.75, hi: 138.75 })];
    const raw: OracleUnit[] = [{
      body: { rect: { x: 0, y: 0, width: 104, height }, stroke: 1.5 },
      pills: [],
      anchors: [{ x: 88, y: 0, side: 'top', stroke: 36 }, { x: 88, y: height, side: 'bottom', stroke: 36 }],
    }, { body: { rect: { x: 0, y: 0, width: 110, height: 40 }, stroke: 1.5 }, pills: [], anchors: [] }];
    expect(g6StemFaults(raw, [{ left: 0, top: 0, line: 1 }, { left: 116.75, top: height + 21.5, line: 2 }]))
      .toEqual(refused ? ['parallel-clearance'] : []);
    const result = wrapPlan(row(units, 2));
    if (refused) expect(result).toMatchObject({ state: 'refused', reason: 'stem-pair', unit: 0, ports: [up[0], down[0]] });
    else {
      if (result.state !== 'placed') throw new Error(JSON.stringify(result));
      expect(g6StemFaults(raw, positions(result))).toEqual([]);
    }
  });

  it('rechecks the absolute same-face pitch after translating the period', () => {
    const stroke = 1.3333334 * 1.5;
    const reach = 10 + (1.5 + stroke) / 2;
    const widths = [50, 50, 72.58];
    const input = row(widths.map((width, at) => unit(width, {
      lo: -reach, hi: width + reach, up: at === 2 ? cluster([44.58, 56.58], stroke) : [],
    })), 2);
    const raw: OracleUnit[] = widths.map((width, at) => ({
      body: { rect: { x: 0, y: 0, width, height: 40 }, stroke: 1.5 }, pills: [],
      anchors: at === 2 ? [44.58, 56.58].map(x => ({ x, y: 0, side: 'top', stroke })) : [],
    }));
    const result = expectPlan(input);
    const placed = positions(result);
    expect(g6StemFaults(raw, placed)).toEqual([]);
    expect(measureWrapClearance(raw, placed, input.rowGaps)).toEqual([]);
    expect(result.offsets.slice(0, 2)).toEqual([0, 0]);
    expect(result.offsets[2]).toBeCloseTo(71.75, 12);
  });
});

function seededRow(seed: number, validPitches = false) {
  let state = Math.imul(seed + 1, 0x9e3779b9);
  const draw = (min: number, max: number): number => {
    state = Math.imul(state, 1664525) + 1013904223;
    return min + Math.floor(((state >>> 0) / 2 ** 32) * (max - min + 1));
  };
  const count = draw(8, 18);
  const lines = draw(2, 8);
  const baselines = Array.from({ length: count }, (_, at) => at === 0 ? 0 : draw(0, 30));
  const raw = baselines.map((_, unitIndex) => {
    if (validPitches && unitIndex === 0 && seed % 4 === 2) {
      // The short left member owns both stems. Its taller peer sets the unit height.
      const height = draw(65, 92);
      const width = 50 + 21.5 + draw(50, 150);
      const stroke = seed % 8 === 2 ? 36 : 3;
      const anchors = [
        { x: 34, y: 0, side: 'top' as const, stroke, link: 'short-up' },
        { x: 16, y: 40, side: 'bottom' as const, stroke, link: 'short-down' },
      ];
      return { body: { rect: { x: 0, y: 0, width, height }, stroke: 1.5 }, anchors, pills: [] };
    }
    const width = draw(50, 400), height = draw(40, 92);
    const body = { rect: { x: 0, y: 0, width, height }, stroke: 1.5 };
    const anchors: (OracleAnchor & { link: string })[] = [];
    const pills: OracleUnit['pills'] = [];
    for (const side of ['top', 'bottom'] as const) {
      const drawnPitch = [12, 13, 15, 20][draw(0, 3)]!;
      const pitch = validPitches ? Math.max(13, drawnPitch) : drawnPitch;
      const inset = 10 + pitch / 2;
      const ends = Math.min(draw(0, 6), Math.floor((width - 2 * inset) / pitch) + 1);
      if (seed % 4 === 0 && side === 'top' || seed % 4 === 1 && side === 'bottom') continue;
      for (let at = 0; at < ends; at++) {
        const x = side === 'top' ? width - inset - at * pitch : inset + at * pitch;
        const y = side === 'top' ? 0 : height;
        anchors.push({ x, y, side, stroke: draw(0, 1) ? 1.5 : 3, link: `${side}-${unitIndex + 1}-${at + 1}` });
        if (pitch >= 15) pills.push({ rect: { x: x - 5.5, y: y - 12, width: 11, height: 24 }, stroke: 1 });
      }
    }
    if (draw(0, 1)) {
      const x = draw(0, 1) ? -12 : width - 12;
      pills.push({ rect: { x, y: height / 2 - 5.5, width: 24, height: 11 }, stroke: 1 });
    }
    return { body, anchors, pills };
  });
  const widest = Math.max(1.5, ...raw.flatMap(item => item.anchors.map(anchor => anchor.stroke)));
  const units = raw.map(({ body, anchors, pills }, at) => {
    const { width, height } = body.rect;
    const reach = 10 + (body.stroke + widest) / 2;
    const ports = (side: OracleAnchor['side']): WrapPort[] => anchors.filter(anchor => anchor.side === side)
      .map(({ x, y, stroke, link }) => ({ offset: x, y, stroke, node: `leaf-${at + 1}`, link }));
    return {
      ...unit(width, {
        height, baselineTop: baselines[at]!, up: ports('top'), down: ports('bottom'),
        lo: Math.min(-reach, ...pills.map(({ rect, stroke }) => rect.x - (stroke + widest) / 2)),
        hi: Math.max(width + reach, ...pills.map(({ rect, stroke }) => rect.x + rect.width + (stroke + widest) / 2)),
        topReach: Math.max(0, ...pills.map(({ rect }) => -rect.y)),
        bottomReach: Math.max(0, ...pills.map(({ rect }) => rect.y + rect.height - height)),
      }),
      bodyStroke: body.stroke, pills,
    };
  });
  return { raw, input: { ...row(units, lines), rowGaps: units.map(() => NODE_GAP + draw(0, 9)) } };
}

function expectRefusedPair(raw: ReturnType<typeof seededRow>['raw'], refusal: Extract<WrapPlanResult, { state: 'refused' }>) {
  if (refusal.reason === 'stem-blocked') throw new Error(JSON.stringify(refusal));
  const { unit: at, ports } = refusal;
  const sameFace = refusal.reason === 'face-pitch';
  expect(new Set(ports.map(port => port.link)).size).toBe(2);
  const unit = raw[at]!;
  const anchors = ports.map(({ link }, index) => {
    const side = sameFace ? refusal.side : refusal.faces[index]!;
    const anchor = unit.anchors.find(item => item.side === side && item.link === link);
    if (anchor === undefined) throw new Error(`Missing ${side} anchor for ${link}`);
    return anchor;
  });
  const findings = measureWrapClearance([{ ...unit, anchors }], [{ left: 0, top: 0, line: 1 }], [0]);
  expect(findings).toHaveLength(1);
  expect(findings[0]).toMatchObject({
    kind: 'stems', units: [0, 0], required: sameFace ? refusal.requiredPitch : refusal.requiredDistance,
  });
  expect(findings[0]!.distance).toBeCloseTo(sameFace ? refusal.pitch : refusal.distance, 10);
}

describe('row wrap uses clear stem corridors', () => {
  it.each([
    { label: 'mixed pitches', validPitches: false, expected: { facePitch: 183, stemPair: 0, placed: 17, bothWays: 1, unequalHeights: 0 } },
    { label: 'valid pitches', validPitches: true, expected: { facePitch: 0, stemPair: 25, placed: 175, bothWays: 75, unequalHeights: 25 } },
  ])('checks 200 rows with $label and preserves the coverage counts', ({ validPitches, expected }) => {
    const totals = { facePitch: 0, stemPair: 0, placed: 0, bothWays: 0, unequalHeights: 0 };
    for (let seed = 0; seed < 200; seed++) {
      const { raw, input } = seededRow(seed, validPitches);
      const result = wrapPlan(input);
      if (result.state === 'refused') {
        if (result.reason === 'face-pitch') totals.facePitch++;
        else totals.stemPair++;
        expectRefusedPair(raw, result);
      } else {
        totals.placed++;
        const faces = new Set(raw.flatMap(item => item.anchors.map(anchor => anchor.side)));
        if (faces.size === 2) totals.bothWays++;
        if (raw.some(({ anchors, body }) => anchors.some(anchor => anchor.side === 'top')
          && anchors.some(anchor => anchor.side === 'bottom' && anchor.y < body.rect.height))) totals.unequalHeights++;
        expect(measureWrapClearance(raw, positions(result), input.rowGaps), `seed ${seed}`).toEqual([]);
        expect(g6StemFaults(raw, positions(result)), `seed ${seed}`).toEqual([]);
      }
    }
    expect(totals).toEqual(expected);
  });

  it('rejects a wrong link in a refusal even when the reported face has a bad pair', () => {
    const { raw, input } = seededRow(0);
    const result = wrapPlan(input);
    if (result.state !== 'refused' || result.reason !== 'face-pitch') throw new Error('Expected the bad pitch in seed 0');
    expectRefusedPair(raw, result);
    expect(() => expectRefusedPair(raw, {
      ...result, ports: [result.ports[0], { ...result.ports[1], link: 'bottom-6-3' }],
    })).toThrow();
  });
});

describe('the four-duo mock-up in pair.md Section 7', () => {
  it.each([
    { padding: 0, oneLine: 613.9, twoLines: 483.9 },
    { padding: 10, oneLine: 693.9, twoLines: 533.9 },
    { padding: 20, oneLine: 773.9, twoLines: 583.9 },
  ])('holds the one-line and two-line widths with $padding px of padding', ({ padding, oneLine, twoLines }) => {
    // Measured leaves in the mock-up, with an anonymous 21.5 px strip.
    const left = 57.986328125, right = 57.8544921875, strip = 21.5;
    const width = left + strip + right + 2 * padding;
    const sample = unit(width, { up: [
      ...cluster([padding + left - 16], 1.5, 'west'),
      ...cluster([padding + left + strip + right - 16], 1.5, 'east'),
    ] });
    expect(Math.abs(4 * width + 3 * NODE_GAP - oneLine)).toBeLessThan(0.25);
    expect(Math.abs(expectPlan(row(repeated(4, sample), 2)).envelope.width - twoLines)).toBeLessThan(0.25);
  });
});
