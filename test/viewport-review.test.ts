import { describe, expect, it } from 'vitest';
import { autoLayout, restoreAutoLayout, saveAutoLayout, viewportWarnings, type ViewportWarning } from '../src/auto/index.js';
import { digest } from '../src/auto/digest.js';
import { svgCanvas } from '../src/auto/render.js';
import { topologyDigest } from '../src/auto/topology.js';
import { restoreFinalLayout, serializeLayoutModel } from '../src/index.js';
import type { TextStyle as NodeText, Viewport as NodeViewport } from '../src/index.js';
import type { Viewport as BrowserViewport } from '../src/browser.js';
import { parse } from '../src/input.js';
import { parseTopology } from '../src/parse.js';
import type { InputDocument, Viewport } from '../src/schema.js';
import type { Drawing } from '../src/auto/types.js';

const small = (all: ViewportWarning[]) => all.flatMap(w => w.code === 'VIEWPORT_TEXT_SMALL' ? [w] : []);
const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted((v as Record<string, unknown>)[k])])) : v;

const bare = 'portograph: 3\ngroups: {}\nnodes: {a: {class: red, ports: [p]}, b: {ports: [q]}}\nlinks: [[a.p, b.q]]\n';
const viewport = 'viewport: {width: 800, height: 600}';
const minimum = 'classes: {red: {title: {minScreenPx: 12}}}\n';

describe('the digest of a document with the two warning fields', () => {
  const drawing = autoLayout(parse(bare)).recommended.drawing;
  const empties = ['sheet: {}\n', 'classes: {}\n', 'sheet: {}\nclasses: {}\n', ''];
  const added = [bare + `sheet: {${viewport}}\n`, bare + minimum, bare + minimum + `sheet: {${viewport}}\n`];
  it('writes the digest of the authored document without the fields, empty maps included', () => {
    for (const empty of empties) {
      const doc = parse(bare + empty);
      expect(topologyDigest(doc)).toBe(digest(doc));
    }
  });
  it('replays such a layout, sorted or not, after the fields are added', () => {
    for (const empty of empties) {
      const saved = saveAutoLayout(parse(bare + empty), drawing);
      for (const text of [saved, JSON.stringify(sorted(JSON.parse(saved)))]) for (const next of added)
        expect(restoreAutoLayout(parse(next), text)).toEqual(drawing);
    }
  });
  it('refuses a digest that holds a warning field', () => {
    const doc = parse(added[2]!), saved = JSON.parse(saveAutoLayout(doc, drawing));
    saved.topology = digest(doc);
    expect(() => restoreAutoLayout(doc, JSON.stringify(saved))).toThrow('digest');
  });
  it('still depends on the size of a title beside a minimum', () => {
    const at = (size: number) => topologyDigest(parse(bare + `classes: {red: {title: {fontSize: ${size}, minScreenPx: 12}}}\n`));
    expect(at(16)).not.toBe(at(17));
  });
});

describe('the difference message beside the two warning fields', () => {
  const nodes = 'portograph: 3\ngroups: {}\n';
  const rest = 'nodes: {a: {class: red, ports: [p]}, b: {ports: [q]}, c: {ports: [r]}}\nlinks: [[a.p, b.q]]\n';
  const message = (before: string, after: string) => {
    const doc = parse(before), saved = saveAutoLayout(doc, autoLayout(doc).recommended.drawing);
    try { restoreAutoLayout(parse(after), saved); } catch (e) { return (e as Error).message; }
    return 'restored';
  };
  it('names the first field of the input order', () => {
    const text = (flow: string, peers: string) => nodes + `sheet: {flow: ${flow}}\n` + rest + `peers: [${peers}]\n`;
    expect(message(text('TB', '[a, b]'), text('BT', '[b, c]'))).toContain('$.sheet.flow is TB in the saved layout and BT');
  });
  it('names the real field inside a map that held only warning fields', () => {
    const before = nodes + `sheet: {${viewport}}\n` + minimum + rest;
    const sized = nodes + 'sheet: {viewport: {width: 900, height: 600}}\nclasses: {red: {title: {minScreenPx: 14, fontSize: 12}}}\n' + rest;
    expect(message(before, sized)).toContain('$.classes.red.title.fontSize is absent in the saved layout and 12');
    const flowed = nodes + 'sheet: {viewport: {width: 900, height: 600}, flow: BT}\n' + minimum + rest;
    expect(message(before, flowed)).toContain('$.sheet.flow is absent in the saved layout and BT');
    // A map that the saved layout does not have at all is no difference when it holds only warning fields.
    expect(message(nodes + rest + 'peers: [[a, b]]\n', before + 'peers: [[b, c]]\n')).toContain('$.peers');
  });
});

const doc = parse(bare), drawing = autoLayout(doc).recommended.drawing;
/** The drawing with a canvas of this size and a node name of 11 px: without a legend the SVG root has the size. */
const canvas = (w: number, h: number): Drawing => ({ ...drawing, canvas: { ...drawing.canvas, w, h },
  items: drawing.items.map(b => ({ ...b, title: { ...b.title, font: 11 } })) });
const wanting = (min: number, screen: Viewport): InputDocument =>
  ({ ...doc, classes: { red: { title: { minScreenPx: min } } }, sheet: { viewport: screen } });
const at = (min: number, screen: Viewport, w: number, h: number) =>
  small(viewportWarnings(canvas(w, h), wanting(min, screen), { legend: false }));

describe('one boundary for the check and for the size that is enough', () => {
  it('accepts the exact size on each axis and refuses one pixel more', () => {
    for (const [min, screen, width, height] of [
      [1.1, { width: 129, height: 100 }, 1290, 1000],
      [7.5, { width: 1500, height: 750 }, 2200, 1100],
      [2.3, { width: 230, height: 115 }, 1100, 550],
    ] as const) {
      expect(at(min, screen, width, height)).toEqual([]);
      expect(at(min, screen, width + 1, height).map(w => [w.limit, w.enough])).toEqual([['width', { width, height }]]);
      expect(at(min, screen, width, height + 1).map(w => [w.limit, w.enough])).toEqual([['height', { width, height }]]);
    }
  });
  it('rounds a size just below the wanted one down', () => {
    expect(at(10, { width: 996, height: 1000 }, 1100, 100)[0]!.reachedPx).toBe(9.9);
  });
  it('takes a minimum of at most three decimals, up to 72', () => {
    const title = (value: string) => () => parseTopology(`nodes: {a: [p]}\nclasses: {x: {title: {minScreenPx: ${value}}}}\n`);
    for (const value of ['1', '72', '7.125']) expect(title(value)).not.toThrow();
    for (const value of ['1.1001', '72.001', '0.999']) expect(title(value)).toThrow('three decimals');
  });
});

describe('the names that the warning counts', () => {
  const wide = { width: 16000, height: 16000 };
  const warnings = (classes: string, nodes: string) => {
    const laid = parse(`portograph: 3\nsheet: {viewport: {width: 16000, height: 16000}}\nclasses: ${classes}\n`
      + `groups: {}\nnodes: ${nodes}\nlinks: []\n`);
    return small(viewportWarnings(autoLayout(laid).recommended.drawing, laid));
  };
  it('reads each occurrence of a repeated port name by itself', () => {
    const found = warnings('{red: {portLabel: {minScreenPx: 20}}, big: {portLabel: {fontSize: 30}}}',
      '{a: {class: red, ports: [x, {name: x, class: big}]}}');
    expect(found.map(w => [w.names, w.fontSize])).toEqual([[1, 9]]);
  });
  it('states that the font is the smallest one, with advice that holds for port classes too', () => {
    const [found] = warnings('{red: {portLabel: {minScreenPx: 20}}, big: {portLabel: {fontSize: 16}}}',
      '{a: {class: red, ports: [p, {name: q, class: big}]}}');
    expect([found!.names, found!.fontSize]).toEqual([2, 9]);
    expect(found!.message).toContain('2 names below');
    expect(found!.message).toContain('smallest font is 9 px');
    expect(found!.message).toContain('each of these names to at least 20 px, port classes included');
  });
  it('takes the minimum of the port class before that of the node class', () => {
    const found = warnings('{red: {portLabel: {minScreenPx: 20}}, big: {portLabel: {minScreenPx: 30}}}',
      '{a: {class: red, ports: [{name: q, class: big}]}}');
    expect(found.map(w => [w.class, w.minScreenPx])).toEqual([['big', 30]]);
  });
  it('does not count a node with an empty label', () => {
    const found = warnings('{red: {title: {minScreenPx: 20}}}', "{a: {class: red, ports: [p]}, b: {class: red, label: '', ports: [p]}}");
    expect(found.map(w => w.names)).toEqual([1]);
  });
  it('warns about a missing viewport for each declared minimum, used or not', () => {
    for (const nodes of ['{a: {ports: [p]}}', "{a: {class: red, label: '', ports: []}}"]) {
      const laid = parse(`portograph: 3\nclasses: {red: {title: {minScreenPx: 12}}}\ngroups: {}\nnodes: ${nodes}\nlinks: []\n`);
      const drawn = autoLayout(laid).recommended.drawing;
      expect(viewportWarnings(drawn, laid).map(w => w.code)).toEqual(['VIEWPORT_MISSING']);
      expect(viewportWarnings(drawn, { ...laid, sheet: { viewport: wide } })).toEqual([]);
    }
  });
});

describe('the extent is that of the exported SVG', () => {
  it('counts the legend, which can change the limiting axis, and follows the export options', () => {
    const laid = parse(`portograph: 3\nclasses: {router: {title: {minScreenPx: 72}}}\ngroups: {}
nodes: {a: {class: provider, ports: [p]}, b: {class: router, ports: [q]}}\nlinks: [[a.p, b.q]]\n`);
    const drawn = autoLayout(laid).recommended.drawing;
    const full = svgCanvas(drawn), none = drawn.canvas;
    expect(full.h).toBeGreaterThan(none.h + 2);
    const width = Math.floor(full.w / 2), height = Math.ceil((width * none.h / none.w + width * full.h / full.w) / 2);
    const screen = { ...laid, sheet: { viewport: { width, height } } };
    expect(small(viewportWarnings(drawn, screen))[0]!.limit).toBe('height');
    expect(small(viewportWarnings(drawn, screen, { legend: false }))[0]!.limit).toBe('width');
  });
});

describe('the types', () => {
  it('need one field in a text style and export the viewport', () => {
    // @ts-expect-error a text style holds at least one field
    const nothing: NodeText = {};
    const screen: NodeViewport & BrowserViewport = { width: 800, height: 600 };
    const typed: InputDocument = { ...doc, classes: { red: { title: { minScreenPx: 12 } } }, sheet: { viewport: screen } };
    expect(nothing).toEqual({});
    expect(restoreFinalLayout(serializeLayoutModel({ document: typed, drawing })).document.classes).toEqual(typed.classes);
  });
});
