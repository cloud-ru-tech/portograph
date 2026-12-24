import { describe, expect, it } from 'vitest';
import { hasNameStyles, sizesNotApplied } from '../src/class-style.js';
import { autoLayout, restoreAutoLayout, saveAutoLayout, viewportWarnings } from '../src/auto/index.js';
import { topologyDigest } from '../src/auto/topology.js';
import type { LabelTurn as NodeTurn, PortLabelStyle as NodePortLabel, TextStyle as NodeText, ViewportWarning } from '../src/index.js';
import type { LabelTurn as BrowserTurn, PortLabelStyle as BrowserPortLabel } from '../src/browser.js';
import { parse } from '../src/input.js';

/** Where `turn` (a drawn field) and `minScreenPx` (a warning only) meet in one `portLabel`. */
const source = (turn: string, min: number) => `portograph: 3
sheet: {flow: TB, viewport: {width: 100, height: 100}}
classes: {up: {portLabel: {turn: ${turn}}}, far: {portLabel: {minScreenPx: ${min}}}}
groups: {}
nodes:
  a: {class: up, ports: [{name: north-transit, class: far}]}
  b: {class: up, ports: [south-transit]}
links: [[a.north-transit, b.south-transit]]
`;
const doc = parse(source('always', 12)), drawing = autoLayout(doc).recommended.drawing, saved = saveAutoLayout(doc, drawing);

describe('turn and minScreenPx in one portLabel', () => {
  it('reads each field by itself, the port class before the node class', () => {
    const port = drawing.pins.find(p => p.owner === 'a')!;
    expect([port.turn, port.textRotation]).toEqual(['always', -90]);
    const [warning] = viewportWarnings(drawing, doc);
    expect(warning).toMatchObject({ code: 'VIEWPORT_TEXT_SMALL', class: 'far', field: 'portLabel', names: 1, fontSize: 9 });
  });
  it('replays a changed minimum and refuses a changed turn with its path', () => {
    for (const min of [8, 20]) expect(restoreAutoLayout(parse(source('always', min)), saved)).toEqual(drawing);
    for (const min of [12, 20]) expect(() => restoreAutoLayout(parse(source('auto', min)), saved))
      .toThrow('$.classes.up.portLabel.turn is always in the saved layout and auto in the input');
  });
  it('counts a turn as a drawn field and a minimum not', () => {
    const only = (label: string) => parse(`classes: {up: {portLabel: ${label}}}\ngroups: {}\nnodes: {a: {class: up, ports: [p]}}\nlinks: []\n`);
    const none = parse('groups: {}\nnodes: {a: {class: up, ports: [p]}}\nlinks: []\n');
    expect([hasNameStyles(only('{turn: always}')), hasNameStyles(only('{minScreenPx: 9}'))]).toEqual([true, false]);
    expect(topologyDigest(only('{turn: always}'))).not.toBe(topologyDigest(none));
    expect(topologyDigest(only('{minScreenPx: 9}'))).toBe(topologyDigest(none));
    expect(topologyDigest(only('{turn: always, minScreenPx: 9}'))).toBe(topologyDigest(only('{turn: always}')));
  });
  it('warns about turned names and counts each of them', () => {
    const both = parse(source('always', 12).replace('{turn: always}', '{turn: always, minScreenPx: 14}'));
    const laid = autoLayout(both).recommended.drawing;
    expect(laid.pins.map(p => p.textRotation)).toEqual([-90, -90]);
    const small = viewportWarnings(laid, both).flatMap((w: ViewportWarning) => w.code === 'VIEWPORT_TEXT_SMALL' ? [[w.class, w.names]] : []);
    expect(small).toEqual([['far', 1], ['up', 1]]);
  });
  it('gives one hand layout warning with each part that applies', () => {
    const size = 'the text sizes of the input classes s are not applied: a hand layout has fixed fonts';
    const turned = 'turn: always of the input classes t has no effect: a hand layout already turns each port label on a top or bottom side';
    const check = 'a hand layout has no viewport check: sheet.viewport and minScreenPx of the input classes m have no effect';
    const classes = { s: { title: { fontSize: 14 } }, t: { portLabel: { turn: 'always' as const } }, m: { portLabel: { minScreenPx: 9 } } };
    const sheet = { viewport: { width: 800, height: 600 } };
    expect(sizesNotApplied({ classes, sheet })).toMatchObject({ path: '$.classes', message: [size, turned, check].join('; ') });
    expect(sizesNotApplied({ classes: { s: classes.s } })?.message).toBe(size);
    expect(sizesNotApplied({ classes: { t: classes.t } })?.message).toBe(turned);
    expect(sizesNotApplied({ classes: { m: classes.m } })?.message)
      .toBe('a hand layout has no viewport check: minScreenPx of the input classes m has no effect');
    expect(sizesNotApplied({ sheet })).toMatchObject({ path: '$.sheet.viewport' });
    expect(sizesNotApplied({ classes: { t: { portLabel: { turn: 'auto' } } } })).toBeUndefined();
  });
  it('needs one field in the parser and in the type', () => {
    const read = (label: string) => () => parse(`classes: {x: {portLabel: ${label}}}\ngroups: {}\nnodes: {}\nlinks: []\n`);
    for (const label of ['{turn: always}', '{minScreenPx: 9}', '{fontSize: 9}']) expect(read(label)).not.toThrow();
    expect(read('{}')).toThrow('Expected fontSize, minScreenPx or turn');
    // @ts-expect-error a port label style holds at least one field
    const nothing: NodePortLabel = {};
    const turn: NodeTurn & BrowserTurn = 'always';
    const styles: (NodePortLabel & BrowserPortLabel)[] = [{ turn }, { minScreenPx: 9 }];
    const text: NodeText = { minScreenPx: 9 };
    expect([nothing, styles.length, text]).toEqual([{}, 2, { minScreenPx: 9 }]);
  });
});
