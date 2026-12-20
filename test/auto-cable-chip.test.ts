/**
 * The chip behind a cable label. A label can stand on the page, on a group frame or on a node. The chip has one
 * colour in every place, and that colour differs from the fills it can stand on, so no label looks bare.
 */
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { bindDrawing, type BindingDocument } from '../src/auto/bind.js';
import { renderAutoDrawio, renderAutoSvg } from '../src/auto/render.js';
import { paint, type AutoTheme } from '../src/auto/snack.js';
import { drawioColour } from '../src/render/drawio-colour.js';
import type { Body, Caption, Drawing, Rect, Terminal, Wire } from '../src/auto/types.js';

const caption = (text: string, font = 12, weight: 400 | 700 = 700): Caption => ({ text, font, weight, lineHeight: font + 2, w: text.length * 6, h: font + 2 });
const centre = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
function node(id: string, x: number, y: number, parent?: string): Body {
  return { id, kind: 'node', parent, x, y, w: 100, h: 60, title: caption(id), margin: 0, titleBox: { x: x + 30, y: y + 22, w: 40, h: 14 } };
}
function port(id: string, owner: Body, side: 'E' | 'W', dy = 30): Terminal {
  return { id, owner: owner.id, side, kind: 'named', active: true, label: caption('p', 9, 400),
    x: (side === 'E' ? owner.x + owner.w : owner.x) - 10, y: owner.y + dy - 7, w: 20, h: 14 };
}
function wire(id: string, from: Terminal, to: Terminal, text: string, labelBox: Rect, extra: Partial<Wire> = {}): Wire {
  return { id, from: from.id, to: to.id, primary: false, points: [centre(from), centre(to)], label: caption(text, 9, 400), labelBox, ...extra };
}

/** One label inside a frame, one on the page between two frames, one over a node, and one on a primary link. */
function sheet(): Drawing {
  const west: Body = { id: 'west', kind: 'group', x: 20, y: 20, w: 420, h: 220, title: caption('West'), margin: 0, titleBox: { x: 200, y: 28, w: 40, h: 14 } };
  const east: Body = { id: 'east', kind: 'group', x: 560, y: 20, w: 160, h: 220, title: caption('East'), margin: 0, titleBox: { x: 620, y: 28, w: 40, h: 14 } };
  const a = node('a', 40, 60, 'west'), b = node('b', 320, 60, 'west'), c = node('c', 590, 60, 'east'), e = node('e', 590, 150, 'east');
  const pins = [port('a.p', a, 'E'), port('b.p', b, 'W'), port('b.q', b, 'E'), port('c.p', c, 'W'),
    port('a.q', a, 'E', 50), port('b.r', b, 'W', 50), port('b.s', b, 'E', 50), port('e.p', e, 'W')];
  const [ap, bp, bq, cp, aq, br, bs, ep] = pins as [Terminal, Terminal, Terminal, Terminal, Terminal, Terminal, Terminal, Terminal];
  return {
    canvas: { x: 0, y: 0, w: 740, h: 260 }, items: [west, east, a, b, c, e], pins,
    links: [
      wire('inside', ap, bp, 'in frame', { x: 200, y: 76, w: 52, h: 11 }),
      wire('between', bq, cp, 'on page', { x: 476, y: 76, w: 46, h: 11 }),
      wire('over', aq, br, 'on node', { x: 330, y: 122, w: 46, h: 11 }, { class: 'dashed', dash: '4 4' }),
      wire('main', bs, ep, 'primary', { x: 476, y: 150, w: 46, h: 11 }, { primary: true }),
    ],
  };
}

function parse(text: string) {
  const errors: string[] = [];
  const doc = new DOMParser({ onError: (level, message) => { errors.push(`${level}: ${message}`); } }).parseFromString(text, 'text/xml');
  expect(errors).toEqual([]);
  return doc;
}
const all = (doc: ReturnType<typeof parse>, tag: string): XmlElement[] => Array.from(doc.getElementsByTagName(tag));
const styleOf = (cell: XmlElement): Record<string, string> =>
  Object.fromEntries(cell.getAttribute('style')!.split(';').filter(Boolean).map(entry => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)]));

/** WCAG relative luminance and contrast of two `#rrggbb` colours. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};
/** The two colours of a draw.io `light-dark(a,b)` pair, or one colour twice. */
const modes = (colour: string): [string, string] => {
  const pair = /^light-dark\((#[0-9a-f]{6}),(#[0-9a-f]{6})\)$/.exec(colour);
  return pair ? [pair[1]!, pair[2]!] : [colour, colour];
};

const THEMES: AutoTheme[] = ['light', 'dark', 'print', 'classic'];

describe('the chip behind a cable label', () => {
  it.each(THEMES)('has one opaque colour in every place, different from the page, the frames and the nodes, in the %s SVG', theme => {
    const d = sheet(), palette = paint(theme, 'svg'), doc = parse(renderAutoSvg(d, theme));
    const chips = all(doc, 'rect').filter(r => r.getAttribute('class') === 'pg-cable-chip');
    expect(chips).toHaveLength(4);
    const fills = new Set(chips.map(r => r.getAttribute('fill')));
    expect([...fills]).toEqual([palette.chip]);
    for (const chip of chips) {
      expect(chip.hasAttribute('fill-opacity')).toBe(false);
      expect(chip.hasAttribute('opacity')).toBe(false);
    }
    // What a label can stand on: the page, a frame at any depth and a node.
    const under = [palette.background, ...[0, 1, 2, 3].map(depth => palette.box(true, depth).fill), palette.box(false, 0).fill];
    for (const fill of under) expect(contrast(palette.chip, fill), `chip on ${fill}`).toBeGreaterThan(1.08);
    // The chip is the box the layout measured for the label.
    const boxes = chips.map(r => ['x', 'y', 'width', 'height'].map(key => Number(r.getAttribute(key))));
    expect(boxes).toEqual(d.links.map(w => [w.labelBox!.x, w.labelBox!.y, w.labelBox!.w, w.labelBox!.h]));
  });

  it.each(THEMES)('keeps the label text legible on the chip in the %s theme', theme => {
    const palette = paint(theme, 'svg');
    expect(contrast(palette.label, palette.chip)).toBeGreaterThan(7);
    expect(contrast(palette.title, palette.chip)).toBeGreaterThan(7);
  });

  it('follows dark mode and print in the adaptive SVG', () => {
    const svg = renderAutoSvg(sheet()), light = paint('light', 'svg').chip;
    expect(svg).toContain(`class="pg-cable-chip" x="200" y="76" width="52" height="11" rx="2" fill="${light}"`);
    const [screen, print] = svg.split('@media print{') as [string, string];
    expect(screen).toContain(`@media screen and (prefers-color-scheme:dark){`);
    expect(screen).toContain(`.pg-snack [fill="${light}"]{fill:${paint('dark', 'svg').chip}}`);
    expect(print).toContain(`.pg-snack [fill="${light}"]{fill:${paint('print', 'svg').chip}}`);
  });

  it.each([...THEMES, 'auto' as const])('gives every labelled link of the %s draw.io file the same label background', theme => {
    const d = sheet(), palette = paint(theme, 'drawio'), doc = parse(renderAutoDrawio(d, theme));
    const links = all(doc, 'object').filter(o => o.getAttribute('pg-kind') === 'link');
    expect(links.map(o => o.getAttribute('label'))).toEqual(['in frame', 'on page', 'on node', 'primary']);
    const [chipLight, chipDark] = modes(palette.chip);
    for (const link of links) {
      const cell = link.getElementsByTagName('mxCell')[0]!, style = styleOf(cell);
      expect(style['labelBackgroundColor']).toBe(palette.chip);
      // The text is plain and stays on the chip in both modes of an adaptive file.
      expect(style['html']).toBe('0');
      const [inkLight, inkDark] = modes(style['fontColor']!);
      expect(contrast(inkLight, chipLight)).toBeGreaterThan(7);
      expect(contrast(inkDark, chipDark)).toBeGreaterThan(7);
      // The binding and the attachment of the link are as before.
      expect(link.getAttribute('pg-id')).toBe(link.getAttribute('id')!.replace('pg-link~', ''));
      expect(cell.getAttribute('source')).toMatch(/^pg-port~/);
      expect(cell.getAttribute('target')).toMatch(/^pg-port~/);
      expect(cell.getAttribute('edge')).toBe('1');
    }
    if (theme === 'auto') {
      expect(palette.chip).toBe(`light-dark(${paint('light', 'svg').chip},${paint('dark', 'svg').chip})`);
      const under = [palette.background, palette.box(true, 0).fill, palette.box(false, 0).fill].map(modes);
      for (const [light, dark] of under) {
        expect(contrast(chipLight, light)).toBeGreaterThan(1.08);
        expect(contrast(chipDark, dark)).toBeGreaterThan(1.08);
      }
    }
  });

  it('keeps the text colour an author gives a link label, on the same chip', () => {
    const css = '.link-label { fill: #aa0000 } .link.dashed .link-label { fill: #0000aa }';
    const d = bindDrawing(sheet(), { css, groups: {}, nodes: {}, links: [] } as unknown as BindingDocument);
    const svg = parse(renderAutoSvg(d, 'light'));
    const labels = all(svg, 'g').filter(g => g.getAttribute('class') === 'pg-cable-label');
    expect(labels.map(g => g.getElementsByTagName('text')[0]!.getAttribute('fill'))).toEqual(['#aa0000', '#aa0000', '#0000aa', '#aa0000']);
    expect(new Set(labels.map(g => g.getElementsByTagName('rect')[0]!.getAttribute('fill')))).toEqual(new Set([paint('light', 'svg').chip]));
    const cells = all(parse(renderAutoDrawio(d, 'light')), 'mxCell').filter(c => c.getAttribute('edge') === '1').map(styleOf);
    // A fixed theme writes each draw.io colour as a pair with one value on both sides (drawioColour).
    expect(cells.map(style => style['fontColor'])).toEqual(['#aa0000', '#aa0000', '#0000aa', '#aa0000'].map(c => drawioColour(c)));
    expect(new Set(cells.map(style => style['labelBackgroundColor']))).toEqual(new Set([paint('light', 'drawio').chip]));
  });
});
