import { describe, expect, it } from 'vitest';
import { sizesNotApplied } from '../src/class-style.js';
import { autoLayout, viewportWarnings, type ViewportWarning } from '../src/auto/index.js';
import { digest } from '../src/auto/digest.js';
import { sameTopology, topologyDigest, topologyMismatch } from '../src/auto/topology.js';
import { fits } from '../src/auto/viewport.js';
import { differenceText, firstDifference } from '../src/input-difference.js';
import { parse } from '../src/input.js';
import type { ClassStyle, InputDocument, Viewport } from '../src/schema.js';

/* Typed documents, also with the `undefined` fields that a program can set and JSON cannot hold. */
type Loose = Record<string, unknown>;
const skeleton = { portograf: 1, nodes: { a: { group: '', class: 'red', ports: [{ name: 'p' }] } }, links: [] };
const ABSENT = Symbol();
const sheets = [ABSENT, undefined, {}, { flow: 'TB' }, { flow: undefined }, { viewport: undefined }, { aspect: 1.5, flow: undefined }];
const classes = [ABSENT, undefined, {}, { red: undefined }, { red: { line: 'dashed' } }, { red: { title: { fontSize: 12 } } },
  { red: { portLabel: { turn: 'always' } } },
  { red: { title: undefined, portLabel: { fontSize: 9 } }, extra: { line: 'solid' } }];
const make = (sheet: unknown, cls: unknown, more: Loose = {}): InputDocument => ({ ...skeleton, groups: {},
  ...(sheet === ABSENT ? {} : { sheet }), ...(cls === ABSENT ? {} : { classes: cls }), ...more }) as unknown as InputDocument;
const documents = sheets.flatMap(sheet => classes.map(cls => make(sheet, cls)));
const json = (doc: InputDocument): InputDocument => JSON.parse(JSON.stringify(doc)) as InputDocument;

/** The document with the two warning fields: a viewport, a minimum beside what class `red` holds, and a new class. */
function warned(doc: InputDocument, width = 800, min = 12): InputDocument {
  const red = (doc.classes?.red ?? {}) as Loose;
  return { ...doc, sheet: { ...doc.sheet, viewport: { width, height: 600 } }, classes: { ...doc.classes,
    red: { ...red, title: { ...(red.title as Loose), minScreenPx: min } }, warn: { portLabel: { minScreenPx: min } } } };
}

const doc = parse('portograph: 3\ngroups: {}\nnodes: {a: {class: red, ports: [p]}}\nlinks: []\n');
const drawing = autoLayout(doc).recommended.drawing;
const found = (font: number, min: number, screen: Viewport, w: number, h: number) => viewportWarnings(
  { ...drawing, canvas: { ...drawing.canvas, w, h }, items: drawing.items.map(b => ({ ...b, title: { ...b.title, font } })) },
  { ...doc, classes: { red: { title: { minScreenPx: min } } }, sheet: { viewport: screen } }, { legend: false })
  .flatMap((v: ViewportWarning) => v.code === 'VIEWPORT_TEXT_SMALL' ? [v] : []);

describe('a saved digest and the two warning fields', () => {
  it('is the digest of the authored document when no warning field is there', () => {
    for (const doc of documents) expect([doc, topologyDigest(doc)]).toEqual([doc, digest(doc)]);
  });
  it('is the same for a document and its JSON round trip', () => {
    for (const doc of documents) for (const each of [doc, warned(doc)]) expect([each, topologyDigest(each)]).toEqual([each, topologyDigest(json(each))]);
  });
  it('holds when the warning fields are added, changed or removed', () => {
    for (const doc of documents) {
      const forms = [doc, warned(doc), warned(doc, 900, 14), { ...doc, sheet: { ...doc.sheet, viewport: { width: 100, height: 100 } } }];
      for (const saved of forms) for (const next of forms)
        expect([saved, next, sameTopology(topologyDigest(saved), next)]).toEqual([saved, next, true]);
    }
  });
  it('does not hold after any other change', () => {
    const changes: ((doc: InputDocument) => InputDocument)[] = [
      doc => ({ ...doc, sheet: { ...doc.sheet, flow: 'BT' } }),
      doc => ({ ...doc, classes: { ...doc.classes, red: { ...doc.classes?.red, line: 'dotted' } } }),
      doc => ({ ...doc, classes: { ...doc.classes, more: { title: { fontSize: 20 } } } }),
      doc => ({ ...doc, groups: { ...doc.groups, empty: {} } }),
      doc => ({ ...doc, meta: {} }),
    ];
    for (const doc of documents) for (const change of changes) for (const [saved, next] of [[doc, change(doc)], [change(doc), doc]] as const)
      for (const a of [saved, warned(saved)]) for (const b of [next, warned(next)])
        expect([a, b, sameTopology(topologyDigest(a), b)]).toEqual([a, b, false]);
  });
  it('reads an undefined class as absent everywhere', () => {
    const doc = make(ABSENT, { red: undefined });
    expect(sizesNotApplied(doc)).toBeUndefined();
    const drawn = autoLayout(doc).recommended.drawing;
    expect(viewportWarnings(drawn, doc)).toEqual([]);
  });
});

describe('a class without a drawn field', () => {
  const forms = [{ red: { title: { minScreenPx: 12 } } }, { red: { title: { minScreenPx: 14 } } }, { red: {} }, { red: { title: {} } }, {}, ABSENT];
  it('is no class: every edit between these forms keeps the digest', () => {
    for (const retained of [{}, { green: { line: 'solid' } }]) {
      const docs = forms.map(cls => make(ABSENT, cls === ABSENT ? (Object.keys(retained).length ? retained : ABSENT) : { ...retained, ...(cls as object | undefined) }));
      for (const saved of docs) for (const next of docs) {
        expect([saved, next, sameTopology(topologyDigest(saved), next)]).toEqual([saved, next, true]);
        expect(topologyMismatch(json(saved), next).message).toContain('damaged or modified');
      }
    }
  });
  it('keeps a line and a font significant', () => {
    for (const [a, b] of [[{ red: {} }, { red: { line: 'dashed' } }], [{ red: { title: { minScreenPx: 12 } } }, { red: { title: { fontSize: 12 } } }],
      [{ red: {}, green: { line: 'solid' } }, {}]])
      expect(sameTopology(topologyDigest(make(ABSENT, a)), make(ABSENT, b))).toBe(false);
  });
  it('paints a link whose class is undefined', () => {
    const doc = make(ABSENT, { red: undefined }, { nodes: { a: { group: '', ports: [{ name: 'p' }] }, b: { group: '', ports: [{ name: 'q' }] } },
      links: [{ class: 'red', from: { node: 'a', port: 'p', ordinal: 1 }, to: { node: 'b', port: 'q', ordinal: 1 } }] });
    expect(() => autoLayout(doc)).not.toThrow();
  });
  it('is not a type', () => {
    // @ts-expect-error a class holds at least one field
    const nothing: ClassStyle = {};
    const some: ClassStyle[] = [{ line: 'solid' }, { title: { fontSize: 12 } }, { portLabel: { minScreenPx: 8 } }];
    expect([nothing, some.length]).toEqual([{}, 3]);
  });
});

describe('the tolerance of a fit', () => {
  it('takes a ratio that a double cannot hold exactly, on both axes', () => {
    for (const [min, screen, px] of [[5.625, 711, 1390.4], [7.5, 177, 259.6]] as const) {
      expect(found(11, min, { width: screen, height: 16000 }, px, 100)).toEqual([]);
      expect(found(11, min, { width: 16000, height: screen }, 100, px)).toEqual([]);
      expect(found(11, min, { width: screen, height: 16000 }, px * (1 + 1e-6), 100).map(v => v.limit)).toEqual(['width']);
      expect(found(11, min, { width: 16000, height: screen }, 100, px * (1 + 1e-6)).map(v => v.limit)).toEqual(['height']);
    }
    const [warning] = found(11, 5.625, { width: 711, height: 1080 }, 1390.4, 3000);
    expect(warning!.message).toContain('this SVG is 1390.4x3000 px');
  });
  it('is far below one pixel for every font and minimum on the largest screen', () => {
    const screen = 16384, wrong: number[][] = [];
    for (let font = 6; font <= 72; font++) for (let t = 1000; t <= 72000; t++) {
      const min = t / 1000, whole = Math.floor(font * screen * 1000 / t), exact = font * screen * 1000 / t;
      if (!fits(whole, font, screen, min) || fits(whole + 1, font, screen, min)
        || !fits(exact, font, screen, min) || fits(exact * (1 + 1e-6), font, screen, min)) wrong.push([font, min]);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  }, 120_000);
});

describe('the path that a mismatch names', () => {
  const nodes = { a: { group: 'g', class: 'red', ports: [{ name: 'p' }] }, b: { group: '', ports: [] } };
  const base = (): InputDocument => ({ portograf: 1, groups: { g: {} }, nodes: structuredClone(nodes), links: [] });
  const edited = (edit: (doc: Loose & InputDocument) => void): InputDocument => { const doc = base(); edit(doc as Loose & InputDocument); return doc; };
  const topologies: Record<string, InputDocument> = {
    base: base(),
    flow: edited(d => { d.sheet = { flow: 'BT' }; }),
    emptyGroup: edited(d => { d.groups.empty = {}; }),
    groupLabel: edited(d => { d.groups.g!.label = 'G'; }),
    nodeClass: edited(d => { d.nodes.b!.class = 'blue'; }),
    node: edited(d => { d.nodes.c = { group: '', ports: [] }; }),
    title: edited(d => { d.title = 'T'; }),
    meta: edited(d => { d.meta = {}; }),
    nodeMeta: edited(d => { d.nodes.a!.meta = {}; }),
    peers: edited(d => { d.peers = [['a', 'b']]; }),
    line: edited(d => { d.classes = { red: { line: 'dashed' } }; }),
    size: edited(d => { d.classes = { red: { title: { fontSize: 12 } } }; }),
    newClass: edited(d => { d.classes = { blue: { line: 'solid' } }; }),
  };
  const said = (saved: InputDocument, next: InputDocument) => topologyMismatch(json(saved), next).message;
  const path = (saved: InputDocument, next: InputDocument) =>
    `Saved layout belongs to a different topology: ${differenceText(firstDifference(saved, next)!)}. Run portograph layout again.`;
  it('is that of the authored change, alone and beside changed warning fields', () => {
    for (const [from, a] of Object.entries(topologies)) for (const [to, b] of Object.entries(topologies)) {
      if (from === to) continue;
      expect([from, to, said(a, b)]).toEqual([from, to, path(a, b)]);
      // The same fields on both sides: the path that the comparison of the authored documents gives.
      expect([from, to, said(warned(a), warned(b, 900, 14))]).toEqual([from, to, path(warned(a), warned(b))]);
      // Fields on one side only add no path: the message is still not about damage or a warning field.
      for (const [x, y] of [[warned(a), b], [a, warned(b)]] as const) {
        expect(said(x, y)).not.toMatch(/damaged|viewport|minScreenPx|\.warn\b/);
      }
    }
  });
  it('names an added and a removed empty group', () => {
    expect(said(base(), warned(topologies.emptyGroup!))).toContain('$.groups.empty');
    expect(said(warned(topologies.emptyGroup!), base())).toContain('$.groups.empty');
  });
  it('says that a digest is damaged only when nothing differs', () => {
    for (const doc of documents) for (const [x, y] of [[doc, warned(doc)], [warned(doc), doc], [doc, doc]] as const)
      expect(said(x, y)).toContain('damaged or modified');
    // A typed class without a drawn field is no class, so nothing differs.
    expect(said(make(ABSENT, { red: {} }), make(ABSENT, ABSENT))).toContain('damaged or modified');
  });
});

describe('the boundary of a fit, on the real side of the SVG', () => {
  it('takes a fractional side that reaches the size', () => {
    expect(found(11, 9, { width: 1145, height: 1080 }, 1399.111111111111, 787)).toEqual([]);
    expect(found(11, 8.785, { width: 16384, height: 301 }, 593, 376.85)).toEqual([]);
  });
  it('accepts the exact side and refuses one just above, on both axes and with three decimals', () => {
    for (const [min, screen] of [[1.001, 91], [9, 450], [8.785, 301], [7.5, 750]] as const) {
      const side = 11 * screen / min, other = 100;
      const exact = Math.floor(side * 1000) / 1000;
      for (const [viewport, w, h] of [[{ width: screen, height: 16000 }, exact, other], [{ width: 16000, height: screen }, other, exact]] as const) {
        expect([min, found(11, min, viewport, w, h)]).toEqual([min, []]);
        const above = found(11, min, viewport, w === exact ? w + 0.001 : w, h === exact ? h + 0.001 : h);
        expect([min, above.map(v => Math.min(v.enough!.width, v.enough!.height))]).toEqual([min, [Math.floor(side)]]);
      }
    }
  });
  it('shows a fractional root size that does not read as within the advice', () => {
    const [warning] = found(11, 11, { width: 1145, height: 1080 }, 1145.01, 787.5);
    expect(warning!.message).toContain('at most 1145x1080 px would be enough; this SVG is 1145.1x787.5 px');
  });
});

describe('advice for a font below the wanted size', () => {
  it('states the whole-pixel font, rounded up, and the drawing size after the change', () => {
    for (const [w, h] of [[97, 68], [3000, 68]] as const) {
      const [warning] = found(7, 7.5, { width: 150, height: 300 }, w, h);
      expect(warning!.enough).toBeUndefined();
      expect(warning!.message).toContain('to at least 8 px, and keep the drawing within 160x320 px after that change');
    }
  });
  it('gives advice that works when it is followed', () => {
    const sheet = (size: number, label: string) => parse(`portograph: 3\nsheet: {viewport: {width: 100, height: 100}}
classes: {red: {title: {minScreenPx: 20, fontSize: ${size}}}}\ngroups: {}\nnodes: {a: {class: red, label: ${label}, ports: []}}\nlinks: []\n`);
    const warnings = (input: InputDocument) => viewportWarnings(autoLayout(input).recommended.drawing, input);
    const before = warnings(sheet(11, 'WWW'));
    expect(before[0]!.message).toContain('to at least 20 px, and keep the drawing within 100x100 px');
    // The font alone enlarges the drawing past that size; a shorter name keeps it within.
    expect(warnings(sheet(20, 'WWW')).map(v => v.code)).toEqual(['VIEWPORT_TEXT_SMALL']);
    expect(warnings(sheet(20, 'W'))).toEqual([]);
  });
});

describe('a root side in the message', () => {
  const screen = { width: 102, height: 102 }, above = 102.00000001020001;
  it('reads above the advice on the axis that does not fit', () => {
    expect(found(11, 11, screen, above, 68)[0]!.message).toContain('at most 102x102 px would be enough; this SVG is 102.1x68 px');
    expect(found(11, 11, screen, 80, above)[0]!.message).toContain('at most 102x102 px would be enough; this SVG is 80x102.1 px');
    expect(found(11, 11, { width: 1411, height: 1080 }, 1411.0000001411001, 787)[0]!.message).toContain('this SVG is 1411.1x787 px');
  });
  it('reads as the whole number on an axis that fits by a rounding error', () => {
    expect(found(11, 11, screen, 102.0000000102, 200)[0]!.message).toContain('this SVG is 102x200 px');
    expect(found(11, 11, screen, 200, 102.0000000102)[0]!.message).toContain('this SVG is 200x102 px');
  });
});
