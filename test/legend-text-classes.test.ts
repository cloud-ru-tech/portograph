import { describe, expect, it } from 'vitest';
import {
  autoLayout, parse, parseTopology, render, renderAutoDrawio, renderAutoPng, renderAutoSvg, restoreAutoLayout, restoreFinalLayout,
  saveAutoLayout, serializeLayoutModel, viewportWarnings,
} from '../src/index.js';
import { legendClasses } from '../src/class-style.js';
import { renderDrawio } from '../src/render/drawio.js';
import { sheetPaint } from '../src/render/paint.js';
import { renderSvg } from '../src/render/svg.js';
import { makeLegend } from '../src/render/legend.js';
import { checkLayoutText, routeLayout } from '../src/index.js';

/** The rows of an automatic legend: `symbol:dc`, `line:default`. */
const rows = (svg: string) => [...svg.matchAll(/class="pg-legend-row" data-id="([^"]+)"/g)].map(m => m[1]);

describe('which class tokens a legend shows', () => {
  const doc = {
    css: '.painted { fill: #ff0000 } @media print { .printed > .dc { stroke: #000000 } }',
    classes: {
      big: { portLabel: { fontSize: 16, turn: 'always' as const, minScreenPx: 10 } },
      heading: { title: { fontSize: 14 }, portLabel: { turn: 'auto' as const } },
      dashed: { portLabel: { fontSize: 16 } }, router: { title: { fontSize: 14 } }, backbone: { title: { fontSize: 14 } },
      uplink: { portLabel: { fontSize: 16 } }, up: { portLabel: { fontSize: 16 } }, sync: { portLabel: { fontSize: 16 } }, internet: { title: { fontSize: 14 } },
      lined: { line: 'dotted' as const, portLabel: { fontSize: 16 } },
      painted: { portLabel: { fontSize: 16 } }, printed: { portLabel: { fontSize: 16 } },
    },
  };
  const shown = legendClasses(doc);

  it('drops a declared class that sets only text', () => {
    expect(shown('dc big')).toBe('dc');
    expect(shown('heading  dc big')).toBe('dc');
    expect(shown('big')).toBeUndefined();
    expect(shown('big heading')).toBeUndefined();
  });

  it('keeps an undeclared, a lined, a built-in and a painted class, and the text as written', () => {
    for (const name of ['dc', 'dashed', 'router', 'backbone', 'uplink', 'up', 'sync', 'internet', 'lined', 'painted', 'printed'])
      expect(shown(`${name} big`), name).toBe(name);
    expect(shown(undefined)).toBeUndefined();
  });

  it('joins the tokens of a sheet that has a text class, and keeps the written text of any other sheet', () => {
    expect(shown('dc  other')).toBe('dc other');
    expect(shown('dc\tother big')).toBe('dc other');
    for (const none of [{}, { classes: { lined: { line: 'dotted' as const } } }]) {
      expect(legendClasses(none)('dc  other')).toBe('dc  other');
      expect(legendClasses(none)('dc big')).toBe('dc big');
    }
  });

  it('takes no class name from a css block that the resolver refuses', () => {
    expect(legendClasses({ classes: doc.classes, css: '.big { fill: #ff0000 } /* open' })('dc big')).toBe('dc');
  });
});

const text = (classes: { dc?: string; only?: string; link?: string; port?: string }, head = '') => `portograph: 3
${head}classes: {big: {title: {fontSize: 14}, portLabel: {fontSize: 16, turn: always}}}
nodes:
  r1: {class: router, ports: [e1, e2, e3]}
  d1: {class: dc, ports: [up]}
  d2: {class: ${classes.dc ?? 'dc'}, ports: [{name: up, class: ${classes.port ?? 'access'}}]}
  d3: {${classes.only ? `class: ${classes.only}, ` : ''}ports: [up]}
links:
  - [r1.e1, d1.up]
  - [r1.e2, d2.up, {${classes.link ? `class: ${classes.link}` : ''}}]
  - [r1.e3, d3.up]
`;

describe('the automatic legend with a text-only class', () => {
  const marked = text({ dc: 'dc big', only: 'big', link: 'big', port: 'big' });
  const doc = parse(marked), drawing = autoLayout(doc, { fast: true }).recommended.drawing;
  const svg = renderAutoSvg(drawing), drawio = renderAutoDrawio(drawing);
  const expected = ['symbol:router', 'symbol:dc', 'line:default'];

  it('has one row for a class with and without the text class, and none for the text class alone', () => {
    expect(rows(svg)).toEqual(expected);
    expect(rows(renderAutoSvg(autoLayout(parse(text({})), { fast: true }).recommended.drawing))).toEqual(expected);
  });

  it('keeps the classes of the elements, and draw.io points each node at a row that exists', () => {
    expect(svg).toContain('class="dc big"');
    expect(drawio).toContain('pg-class="big"');
    expect(drawio).toContain('pg-class="dc big"');
    const ids = [...drawio.matchAll(/id="pg-legendRow~([^"]+)"/g)].map(m => m[1]);
    expect(ids).toEqual(expected);
    const symbols = [...drawio.matchAll(/pg-symbol="([^"]+)"/g)].map(m => m[1]);
    expect(symbols.sort()).toEqual(['dc', 'dc', 'router']);
  });

  it('is the same on replay, without the topology record and in the PNG', () => {
    const saved = saveAutoLayout(doc, drawing);
    expect(renderAutoSvg(restoreAutoLayout(doc, saved))).toBe(svg);
    const model = restoreFinalLayout(serializeLayoutModel({ document: doc, drawing }));
    expect(render(model)).toBe(svg);
    const copy = structuredClone(drawing);
    expect(rows(renderAutoSvg(copy, 'auto', {}, doc))).toEqual(expected);
    expect(renderAutoDrawio(copy, 'auto', doc)).toBe(drawio);
    const height = (svg: string) => Number(/ height="([\d.]+)"/.exec(svg)![1]);
    expect(renderAutoPng(drawing, 1, 'light').readUInt32BE(20)).toBe(Math.ceil(height(renderAutoSvg(drawing, 'light'))));
  });

  it('labels the row without the text class, also when the node with it comes first', () => {
    const first = parse(text({}).replace('d1: {class: dc,', 'd1: {class: dc big,'));
    const svg = renderAutoSvg(autoLayout(first, { fast: true }).recommended.drawing);
    expect([...svg.matchAll(/data-id="symbol:dc"[\s\S]*?<text[^>]*>([^<]*)</g)].map(m => m[1])).toEqual(['dc']);
  });

  it('checks the screen size with the legend of the passed document', () => {
    // A narrow drawing: one row more in the legend makes it taller.
    const narrow = parse(`portograph: 3
sheet: {viewport: {width: 100, height: 100}}
classes: {big: {portLabel: {fontSize: 16, minScreenPx: 10}}}
nodes: {a: {class: a_rather_long_class_name, ports: [e]}, b: {class: a_rather_long_class_name big, ports: [e]}}
links: [[a.e, b.e]]
`);
    const laid = autoLayout(narrow, { fast: true }).recommended.drawing;
    expect(viewportWarnings(structuredClone(laid), narrow)).toEqual(viewportWarnings(laid, narrow));
  });

  it('keeps the row of a class that the author CSS paints', () => {
    const painted = parse(text({ dc: 'dc big' }, "css: '.big { fill: #ff0000 }'\n"));
    expect(rows(renderAutoSvg(autoLayout(painted, { fast: true }).recommended.drawing)))
      .toEqual(['symbol:router', 'symbol:dc', 'symbol:dc big', 'line:default']);
  });
});

describe('the hand layout legend with a text-only class', () => {
  const doc = parseTopology(text({ dc: 'dc big', only: 'big', link: 'big', port: 'big' }).replace('nodes:', 'groups: {g: {}}\nnodes:'));

  it('has no entry and no label for the text class', () => {
    const legend = makeLegend(doc, 800, 0)!;
    expect(legend.entries.map(e => [e.key, e.label])).toEqual([['node:dc', 'Dc'], ['node:router', 'Router'], ['node:', 'Default node'], ['link:', 'Default link']]);
  });

  it('paints a node by the classes that its legend shows, also when the text class is first', async () => {
    const marked = (a: string, b: string, d: string) => parseTopology(`portograph: 3
classes: {big: {title: {fontSize: 14}}}
groups: {g: {}}
nodes: {a: {class: ${a}}, b: {${b}}, c: {}, d: {class: ${d}}}
links: [[a, b], [a, c], [a, d]]
`);
    const doc = marked('big dc', 'class: big', 'dc big'), paint = sheetPaint(doc);
    expect(paint.node('big dc')).toEqual(paint.node('dc'));
    expect(paint.node('big')).toEqual(paint.node(undefined));
    expect(makeLegend(doc, 800, 0)!.entries.map(e => e.label)).toEqual(['Dc', 'Default node', 'Default link']);
    const fills = async (input: typeof doc) => {
      const checked = checkLayoutText(input, 'layout: 1\nnodes: {a: 8 1, b: 1 8, c: 8 8, d: 15 8}\nlinks: {a~b: auto, a~c: auto, a~d: auto}');
      const routed = await routeLayout(input, checked.resolved!);
      return [...renderSvg(input, routed.geometry, routed.routes).matchAll(/ fill="([^"]+)"/g)].map(m => m[1]);
    };
    expect(await fills(doc)).toEqual(await fills(marked('dc', '', 'dc')));
  });

  it('points each draw.io node at the row of its class without the text class', async () => {
    // Unnamed link ends: the hand layout then needs no `ports` block.
    const bare = parseTopology(`portograph: 3
classes: {big: {title: {fontSize: 14}}}
groups: {g: {}}
nodes: {r1: {class: router}, d1: {class: dc}, d2: {class: dc big}, d3: {class: big}}
links: [[r1, d1], [r1, d2], [r1, d3]]
`);
    const checked = checkLayoutText(bare, 'layout: 1\nnodes: {r1: 8 1, d1: 1 8, d2: 8 8, d3: 15 8}\nlinks: {r1~d1: auto, r1~d2: auto, r1~d3: auto}');
    expect(checked.errors).toEqual([]);
    const routed = await routeLayout(bare, checked.resolved!);
    const xml = renderDrawio(bare, routed.geometry, routed.routes);
    expect([...xml.matchAll(/pg-symbol="([^"]+)"/g)].map(m => m[1]).sort()).toEqual(['dc', 'dc', 'router']);
    expect(xml).toContain('pg-class="dc big"');
    expect(xml).not.toContain('pg:legend:node:dc%20big');
  });
});
