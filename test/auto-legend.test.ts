/** The generated legend of an automatic drawing: when it exists, what it lists, where it stands and the ids of its cells. */
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { drawingBindings } from '../src/auto/bind.js';
import { LEGEND, legend } from '../src/auto/legend.js';
import { paint } from '../src/auto/snack.js';
import type { Body, Caption, Drawing, Rect, Terminal, Wire } from '../src/auto/types.js';

const caption = (text: string, font = 12): Caption => ({ text, font, weight: 700, lineHeight: font + 4, w: text.length * 7, h: font + 4 });
function node(id: string, x: number, extra: Partial<Body> = {}): Body {
  return { id, kind: 'node', x, y: 100, w: 100, h: 60, title: caption(id), margin: 0, titleBox: { x: x + 30, y: 122, w: 40, h: 16 }, ...extra };
}
/** A port box on the bottom edge of a node, or a dot there. */
function pin(id: string, owner: Body, kind: Terminal['kind'], cls?: string): Terminal {
  const size = kind === 'named' ? { w: 24, h: 14 } : { w: 6, h: 6 };
  return { id, owner: owner.id, side: 'S', kind, active: true, class: cls, label: kind === 'named' ? caption('p', 9) : undefined,
    x: owner.x + owner.w / 2 - size.w / 2, y: owner.y + owner.h - size.h / 2, ...size };
}
const centre = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
function wire(id: string, from: Terminal, to: Terminal, extra: Partial<Wire> = {}): Wire {
  const a = centre(from), b = centre(to);
  return { id, from: from.id, to: to.id, primary: false, points: [a, { x: a.x, y: 200 }, { x: b.x, y: 200 }, b], ...extra };
}
/** Two nodes and one link, with the canvas 20 px around what is painted (x 40..360, y 100..200). */
function sheet(a: Partial<Body> = {}, b: Partial<Body> = {}, links: Partial<Wire>[] = [{}], classes: (string | undefined)[] = []): Drawing {
  const left = node('a', 40, a), right = node('b', 260, b);
  const pins = links.flatMap((_, i) => [pin(`a.p${i}`, left, 'named', classes[2 * i]), pin(`b.p${i}`, right, 'named', classes[2 * i + 1])]);
  return { canvas: { x: 20, y: 80, w: 360, h: 140 }, items: [left, right], pins,
    links: links.map((extra, i) => wire(`L${i}`, pins[2 * i]!, pins[2 * i + 1]!, extra)) };
}
const light = paint('light', 'svg');

function parse(text: string): XmlElement {
  const errors: string[] = [];
  const doc = new DOMParser({ onError: (level, message) => { errors.push(`${level}: ${message}`); } }).parseFromString(`<root xmlns:xml="http://www.w3.org/XML/1998/namespace">${text}</root>`, 'text/xml');
  expect(errors).toEqual([]);
  return doc.documentElement!;
}
const all = (root: XmlElement, tag: string): XmlElement[] => Array.from(root.getElementsByTagName(tag));
const rows = (svg: string) => all(parse(svg), 'g').filter(g => g.getAttribute('class') === 'pg-legend-row');
const labels = (svg: string) => rows(svg).map(g => `${g.getAttribute('data-id')} ${g.getElementsByTagName('text')[0]!.textContent}`);
const cell = (root: XmlElement, id: string) => all(root, 'mxCell').find(c => c.getAttribute('id') === id)!;
const geometry = (c: XmlElement) => {
  const g = c.getElementsByTagName('mxGeometry')[0]!;
  return { x: Number(g.getAttribute('x')), y: Number(g.getAttribute('y')), w: Number(g.getAttribute('width')), h: Number(g.getAttribute('height')) };
};

describe('when a drawing has a legend', () => {
  it('has none for one line style and at most one symbol', () => {
    for (const d of [sheet(), sheet({ class: 'router' }, { class: 'router extra' })]) {
      expect(legend(d, light)).toEqual({ canvas: d.canvas, svg: '', drawio: '' });
    }
  });

  it('has one for two symbols, two line styles, two port roles, or one role beside another variant', () => {
    expect(labels(legend(sheet({ class: 'router' }, { class: 'provider' }), light).svg)).toEqual(['symbol:provider Provider', 'symbol:router Router', 'line:default Default link']);
    expect(labels(legend(sheet({}, {}, [{}, { class: 'dashed' }]), light).svg)).toEqual(['line:default Default link', 'line:dashed Dashed link']);
    expect(labels(legend(sheet({}, {}, [{}], ['peer', 'uplink up']), light).svg)).toEqual(['port:uplink Uplink', 'port:peer Peer', 'line:default Default link']);
    expect(labels(legend(sheet({}, {}, [{}], ['mgmt']), light).svg)).toEqual(['port:mgmt Mgmt', 'line:default Default link']);
  });

  it('gives no row to a status, to an unknown port token or to a port with no box', () => {
    const d = sheet({}, {}, [{}, {}], ['up', 'down custom', 'admin-down']);
    d.pins.push(pin('a.dot', d.items[0]!, 'anonymous', 'uplink peer'));
    expect(legend(d, light).svg).toBe('');
  });

  it('lists a class once, by the profile class that paints it, and other classes by first use after the profile ones', () => {
    const d = sheet({ class: 'site-b' }, { class: 'rr edge' }, [{ class: 'zeta' }, { class: 'signal backup' }, { class: 'alpha' }, {}]);
    d.items.push(node('c', 480, { class: 'site-a' }), node('e', 700, { class: 'rr' }));
    expect(labels(legend(d, light).svg)).toEqual([
      'symbol:rr Route reflector', 'symbol:site-b site-b', 'symbol:site-a site-a',
      'line:default Default link', 'line:signal Signal link', 'line:zeta zeta', 'line:alpha alpha',
    ]);
  });
});

describe('what a legend row shows', () => {
  it('draws the icon tile of a symbol in the colour of its class, and the port wash for a node with no icon', () => {
    const d = sheet({ class: 'router', cardIcon: 'router' }, { class: 'provider' });
    (d.items[1] as Body & { stackedIcon?: string }).stackedIcon = 'cloud';
    d.items.push(node('c', 480, { class: 'tbr' }));
    const found = rows(legend(d, light).svg);
    expect(found.map(g => g.getAttribute('data-id'))).toEqual(['symbol:provider', 'symbol:router', 'symbol:tbr', 'line:default']);
    const [provider, router, tbr] = found as [XmlElement, XmlElement, XmlElement];
    // provider is blue and router is violet; each tile has its glyph.
    expect(provider.getElementsByTagName('rect')[0]!.getAttribute('fill')).toBe('#5388d1');
    expect(router.getElementsByTagName('rect')[0]!.getAttribute('fill')).toBe('#aa6cc1');
    for (const row of [provider, router]) expect(row.getElementsByTagName('path')).toHaveLength(1);
    // tbr shows no icon in the drawing: its row has the pink wash its ports have, and no glyph.
    expect(tbr.getElementsByTagName('rect')[0]!.getAttribute('fill')).toBe(light.pin(d.pins[0]!, d.items[2]!).fill);
    expect(tbr.getElementsByTagName('path')).toHaveLength(0);
  });

  it('qualifies the row id with the icon when one class shows two icons, as pg-symbol does', () => {
    const d = sheet({ class: 'router', cardIcon: 'router', icon: 'router' }, { class: 'router', cardIcon: 'server', icon: 'server' });
    const result = legend(d, paint('auto', 'drawio'));
    const symbols = d.items.map(b => drawingBindings(d).node(b).attributes['pg-symbol']);
    expect(symbols).toEqual(['router:router', 'router:server']);
    expect(labels(result.svg)).toEqual(['symbol:router:router Router', 'symbol:router:server Router', 'line:default Default link']);
    for (const symbol of symbols) expect(cell(parse(result.drawio), `pg-legendRow~symbol:${symbol}`)).toBeDefined();
  });

  it('draws a port role as a sample port and a line with the stroke of its class', () => {
    const d = sheet({}, {}, [{}, { class: 'dashed', dash: '4 4' }, { class: 'sync', primary: true, trace: 2 }], ['uplink', 'loopback']);
    const found = rows(legend(d, light).svg);
    expect(found.map(g => g.getAttribute('data-id'))).toEqual(['port:uplink', 'port:loopback', 'line:default', 'line:dashed', 'line:sync']);
    const [uplink, loopback, plain, dashed, sync] = found as [XmlElement, XmlElement, XmlElement, XmlElement, XmlElement];
    const box = uplink.getElementsByTagName('rect')[0]!;
    expect([box.getAttribute('width'), box.getAttribute('height'), box.getAttribute('fill')]).toEqual(['26', '10', '#d6e2f4']);
    expect(loopback.getElementsByTagName('rect')[0]!.getAttribute('fill')).toBe('#fdfdfd');
    // The sample carries the class of a port or a cable, so the print rules of the sheet reach it.
    expect(uplink.getElementsByTagName('g')[0]!.getAttribute('class')).toBe('pg-legend-swatch pg-port');
    expect(uplink.getElementsByTagName('g')[0]!.getAttribute('data-class')).toBe('uplink');
    const stroke = (row: XmlElement) => ['stroke', 'stroke-width', 'stroke-dasharray', 'data-class'].map(key => row.getElementsByTagName('line')[0]!.getAttribute(key));
    expect(stroke(plain)).toEqual(['#787b8a', '1.25', null, 'default']);
    expect(stroke(dashed)).toEqual(['#787b8a', '1.25', '4 4', 'dashed']);
    // A logical class has the overlay colour. The sample is not the primary stroke or the tracing colour of one link.
    expect(stroke(sync)).toEqual(['#5388d1', '1.25', null, 'sync']);
  });

  it('gives the tap of a mesh bus the line of its class and no symbol to the bus', () => {
    const d = sheet({ class: 'router' }, {}, []);
    const bus: Body = { id: ':mesh:0', kind: 'mesh', class: 'sync', mesh: [['one', 'a', 'b']], x: 40, y: 20, w: 320, h: 30, title: caption('sync mesh'), margin: 3, titleBox: { x: 44, y: 27, w: 63, h: 16 } };
    const joint: Terminal = { id: ':mesh:0:0:joint', owner: bus.id, side: 'S', kind: 'anonymous', active: true, x: 87, y: 47, w: 6, h: 6 };
    const source: Terminal = { ...pin(':mesh:0:0:source', d.items[0]!, 'anonymous'), side: 'N', y: 97 };
    d.items.push(bus);
    d.pins.push(joint, source, pin('b.p', d.items[1]!, 'named'), pin('a.p', d.items[0]!, 'named'));
    d.links.push({ id: ':mesh:0:0', from: source.id, to: joint.id, primary: false, class: 'sync', points: [centre(source), centre(joint)] },
      wire('L', d.pins[3]!, d.pins[2]!));
    expect(labels(legend(d, light).svg)).toEqual(['symbol:router Router', 'line:default Default link', 'line:sync sync']);
  });
});

describe('where the legend stands', () => {
  const d = sheet({ class: 'router', cardIcon: 'router' }, { class: 'provider', cardIcon: 'cloud' }, [{}, { class: 'dashed' }], ['uplink', 'peer']);
  const result = legend(d, light);

  it('is a strip below everything the drawing paints, from its left edge, and grows the canvas with the same padding', () => {
    const boxes = rows(result.svg).map(g => {
      const text = g.getElementsByTagName('text')[0]!;
      return { x: Number(text.getAttribute('x')), y: Number(text.getAttribute('y')) };
    });
    // The painted box is x 40..360, y 100..200, and the canvas has 20 px around it.
    expect(Math.min(...boxes.map(b => b.x))).toBe(40 + LEGEND.symbol + LEGEND.swatchGap);
    for (const b of boxes) expect(b.y).toBeGreaterThan(200 + LEGEND.gap);
    expect(result.canvas.x).toBe(d.canvas.x);
    expect(result.canvas.y).toBe(d.canvas.y);
    expect(result.canvas.w).toBe(d.canvas.w);
    const strip = geometry(cell(parse(result.drawio), 'pg-legend'));
    expect(strip.y + d.canvas.y).toBe(200 + LEGEND.gap);
    expect(result.canvas.y + result.canvas.h).toBe(strip.y + d.canvas.y + strip.h + 20);
    expect(d.canvas).toEqual({ x: 20, y: 80, w: 360, h: 140 });
  });

  it('wraps at the width of the drawing and never puts two entries on one place', () => {
    const root = parse(result.drawio), strip = geometry(cell(root, 'pg-legend'));
    const placed = all(root, 'mxCell').filter(c => c.getAttribute('id')!.startsWith('pg-legendRow~')).map(geometry);
    expect(placed).toHaveLength(6);
    expect(new Set(placed.map(r => r.y)).size).toBeGreaterThan(1);
    for (const r of placed) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(320 + 1e-6);
      expect(r.x + r.w).toBeLessThanOrEqual(strip.w + 1e-6);
    }
    for (const a of placed) for (const b of placed) {
      if (a !== b && a.y === b.y && a.x < b.x) expect(a.x + a.w + LEGEND.columnGap).toBeLessThanOrEqual(b.x + 1e-6);
    }
  });

  it('gives a row that is wider than the drawing its own line and widens the canvas for it', () => {
    const narrow = sheet({ class: 'a class with a very long name that is wider than the two nodes of this small drawing together' }, { class: 'router' });
    narrow.items[1]!.x = 150;
    narrow.pins[1]!.x -= 110;
    narrow.links[0]!.points = [centre(narrow.pins[0]!), centre(narrow.pins[1]!)];
    narrow.canvas = { x: 20, y: 80, w: 250, h: 140 };
    const wide = legend(narrow, light);
    expect(wide.canvas.w).toBeGreaterThan(narrow.canvas.w);
    const strip = geometry(cell(parse(wide.drawio), 'pg-legend'));
    expect(wide.canvas.x + wide.canvas.w).toBe(strip.x + narrow.canvas.x + strip.w + 20);
  });
});

describe('the legend cells of a draw.io file', () => {
  const d = sheet({ class: 'router', cardIcon: 'router' }, { class: 'my~class' }, [{}, { class: 'dashed', dash: '4,4' }], ['uplink', 'peer']);
  d.canvas = { x: -60, y: 30, w: 440, h: 190 };
  const dark = paint('auto', 'drawio'), result = legend(d, dark), root = parse(result.drawio);
  const ids = all(root, 'mxCell').map(c => c.getAttribute('id'));

  it('keeps the ids of release 0.5.1: pg-legend, a row for each entry and a swatch inside the row', () => {
    expect(ids).toEqual([
      'pg-legend',
      'pg-legendRow~symbol:router', 'pg-legendSwatch~symbol:router',
      'pg-legendRow~symbol:my%7eclass', 'pg-legendSwatch~symbol:my%7eclass',
      'pg-legendRow~port:uplink', 'pg-legendSwatch~port:uplink',
      'pg-legendRow~port:peer', 'pg-legendSwatch~port:peer',
      'pg-legendRow~line:default', 'pg-legendSwatch~line:default',
      'pg-legendRow~line:dashed', 'pg-legendSwatch~line:dashed',
    ]);
    // The row id of a symbol is `symbol:` and the pg-symbol of its nodes.
    for (const b of d.items) expect(ids).toContain(`pg-legendRow~symbol:${drawingBindings(d).node(b).attributes['pg-symbol']}`);
    expect(cell(root, 'pg-legend').getAttribute('parent')).toBe('pg-layer~diagram');
    for (const id of ids.filter(id => id!.startsWith('pg-legendRow~'))) expect(cell(root, id!).getAttribute('parent')).toBe('pg-legend');
    for (const id of ids.filter(id => id!.startsWith('pg-legendSwatch~')))
      expect(cell(root, id!).getAttribute('parent')).toBe(id!.replace('pg-legendSwatch~', 'pg-legendRow~'));
    // No cell is a binding.
    expect(result.drawio).not.toMatch(/<object|pg-kind/);
  });

  it('states the strip from the top-left corner of the canvas, at the place the SVG has it', () => {
    const strip = geometry(cell(root, 'pg-legend')), row = geometry(cell(root, 'pg-legendRow~symbol:router'));
    expect([strip.x + d.canvas.x, strip.y + d.canvas.y]).toEqual([40, 220]);
    const text = rows(legend(d, light).svg)[0]!.getElementsByTagName('text')[0]!;
    expect(strip.x + row.x + d.canvas.x + LEGEND.symbol + LEGEND.swatchGap).toBe(Number(text.getAttribute('x')));
  });

  it('writes the name as the label of the row and the paint of the palette on the swatch', () => {
    expect(cell(root, 'pg-legendRow~port:uplink').getAttribute('value')).toBe('Uplink');
    expect(cell(root, 'pg-legendRow~symbol:my%7eclass').getAttribute('value')).toBe('my~class');
    expect(cell(root, 'pg-legendRow~line:dashed').getAttribute('style')).toContain('fontColor=light-dark(#41424e,#e6e8ef);');
    expect(cell(root, 'pg-legendSwatch~port:uplink').getAttribute('style')).toContain('fillColor=light-dark(#d6e2f4,');
    const line = cell(root, 'pg-legendSwatch~line:dashed').getAttribute('style')!;
    expect(line).toContain('shape=line;strokeColor=light-dark(#787b8a,#8b8e9b);strokeWidth=1.25;dashed=1;dashPattern=4 4;');
    // A symbol icon swatch is a native vector stencil whose fill and stroke adapt with light-dark() pairs.
    const symbol = cell(root, 'pg-legendSwatch~symbol:router').getAttribute('style')!;
    expect(symbol).toContain('shape=stencil(');
    expect(symbol).toContain('fillColor=light-dark(#aa6cc1,#b68bd5);');
    expect(symbol).toContain('strokeColor=light-dark(#ffffff,#1c1c24);');
    expect(symbol).toContain('aspect=fixed;');
  });
});
