/**
 * Native draw.io vector stencils for default profile icons (node icons and legend symbol swatches).
 * Tests the single source of truth against `src/render/icons.ts` (paths and tile metrics) and
 * the exported XML through `renderAutoDrawio`.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { autoLayout, parse, parseTopology, renderAutoDrawio } from '../src/index.js';
import { ICON_TILE, NETWORK_ICON_PATHS, handIconTile } from '../src/render/icons.js';
import * as runtimeStencil from '../src/render/icon-stencil.js';
import { HAND_ICON_STENCILS, HAND_LEGEND_ICON_STENCILS, ICON_STENCILS, LEGEND_ICON_STENCILS, iconStencilShape } from '../src/render/icon-stencil.js';
import { OUTER_STROKE_WIDTH, iconStencilXml, svgPathToStencilCommands } from '../scripts/gen-icon-stencils.mjs';
import { paint, type AutoTheme } from '../src/auto/snack.js';

const ROOT = resolve(import.meta.dirname, '..');

function parseXml(text: string): XmlElement {
  const errors: string[] = [];
  const doc = new DOMParser({ onError: (level, message) => { errors.push(`${level}: ${message}`); } })
    .parseFromString(text, 'text/xml');
  expect(errors).toEqual([]);
  return doc.documentElement!;
}

function parseStyle(style: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const part of style.split(';')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    map[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return map;
}

function decodeStencil(shapeValue: string): string {
  const match = /^stencil\(([^)]+)\)$/.exec(shapeValue);
  expect(match, `expected shape=stencil(...), got ${shapeValue}`).not.toBeNull();
  return inflateRawSync(Buffer.from(match![1]!, 'base64')).toString('utf8');
}

describe('profile icon stencil source of truth', () => {
  it('shares one tile geometry definition alongside NETWORK_ICON_PATHS', () => {
    expect(ICON_TILE).toEqual({
      size: 24,
      radius: 4,
      inset: 3,
      scale: 0.75,
      strokeWidth: 1.7,
    });
  });

  it('keeps the converter out of the shipped runtime module', () => {
    expect(Object.keys(runtimeStencil).sort()).toEqual([
      'HAND_ICON_STENCILS',
      'HAND_LEGEND_ICON_STENCILS',
      'ICON_STENCILS',
      'LEGEND_ICON_STENCILS',
      'iconStencilShape',
      'profileIconStyle',
    ]);
  });

  it('derives every checked-in node and legend stencil from NETWORK_ICON_PATHS and the tile of its drawing', () => {
    const iconKeys = Object.keys(NETWORK_ICON_PATHS);
    for (const [cap, table, tile] of [
      ['butt', ICON_STENCILS, ICON_TILE], ['round', LEGEND_ICON_STENCILS, ICON_TILE],
      ['hand', HAND_ICON_STENCILS, handIconTile(24)], ['handLegend', HAND_LEGEND_ICON_STENCILS, handIconTile(18)],
    ] as const) {
      expect(Object.keys(table)).toEqual(iconKeys);
      const expectedArc = String(Math.round((tile.radius / tile.size) * 100 * 10000) / 10000);
      const expectedStroke = String(Math.round(tile.strokeWidth * tile.scale * 10000) / 10000);
      for (const key of iconKeys) {
        const encoded = table[key]!;
        const inflated = inflateRawSync(Buffer.from(encoded, 'base64')).toString('utf8');
        const expected = iconStencilXml(key, cap);
        expect(inflated, `${key}:${cap}`).toBe(expected);

        const shape = parseXml(inflated);
        expect(shape.tagName).toBe('shape');
        expect(shape.getAttribute('w')).toBe(String(tile.size));
        expect(shape.getAttribute('h')).toBe(String(tile.size));
        expect(shape.getAttribute('aspect')).toBe('fixed');
        const outerWidth = Number(shape.getAttribute('strokewidth'));
        expect(outerWidth).toBe(OUTER_STROKE_WIDTH);
        expect(outerWidth).toBe(8);
        // draw.io getSvgScreenOffset/getSvgShapeOffset shift by 0.5 px iff round(outerWidth * scale) is odd.
        for (const scale of [0.5, 0.75, 1, 1.25, 1.5, 2, 3]) {
          expect(Math.max(1, Math.round(outerWidth * scale)) % 2, `${key}:${cap}@${scale}x`).toBe(0);
        }

        const roundrect = shape.getElementsByTagName('roundrect')[0]!;
        expect([roundrect.getAttribute('x'), roundrect.getAttribute('y'), roundrect.getAttribute('w'), roundrect.getAttribute('h'), roundrect.getAttribute('arcsize')])
          .toEqual(['0', '0', String(tile.size), String(tile.size), expectedArc]);
        expect(shape.getElementsByTagName('strokewidth')[0]!.getAttribute('width')).toBe(expectedStroke);
        expect(shape.getElementsByTagName('linejoin')[0]!.getAttribute('join')).toBe(tile === ICON_TILE ? 'round' : 'miter');
        const linecaps = shape.getElementsByTagName('linecap');
        if (cap === 'round') {
          expect(linecaps).toHaveLength(1);
          expect(linecaps[0]!.getAttribute('cap')).toBe('round');
        } else {
          expect(linecaps).toHaveLength(0);
        }
        expect(shape.getElementsByTagName('path')).toHaveLength(1);
        expect(shape.getElementsByTagName('stroke')).toHaveLength(1);
      }
    }
  });

  it('falls back to the default star stencil for unknown and prototype icon names', () => {
    for (const name of ['unknown-device', 'constructor', 'toString', '__proto__']) {
      expect(iconStencilShape(name)).toBe(`stencil(${ICON_STENCILS.default})`);
      expect(iconStencilShape(name, 'round')).toBe(`stencil(${LEGEND_ICON_STENCILS.default})`);
      expect(iconStencilXml(name, 'butt')).toBe(iconStencilXml('default', 'butt'));
      expect(iconStencilXml(name, 'round')).toBe(iconStencilXml('default', 'round'));
    }
  });

  it('refuses unsupported commands and malformed tails after close, while accepting valid commands after close', () => {
    expect(() => svgPathToStencilCommands('M0 0 C1 1 2 2 3 3')).toThrow(/Unsupported SVG path command/);
    // V03-2: close clears the active command so trailing junk throws instead of looping forever.
    for (const bad of ['M1 1z 2', 'M1 1z?', 'M1 1Z 5', 'M1 1Z,3']) {
      expect(() => svgPathToStencilCommands(bad), bad).toThrow(/Expected path command/);
    }
    expect(svgPathToStencilCommands('M1 1zM4 4l2 2')).toBe(
      '<move x="3.75" y="3.75"/><close/><move x="6" y="6"/><line x="7.5" y="7.5"/>',
    );
    expect(svgPathToStencilCommands('M1 1z L4 4')).toBe(
      '<move x="3.75" y="3.75"/><close/><line x="6" y="6"/>',
    );
    expect(svgPathToStencilCommands('M1 1Z H5')).toBe(
      '<move x="3.75" y="3.75"/><close/><line x="6.75" y="3.75"/>',
    );
  });
});

describe('renderAutoDrawio native vector profile icons', () => {
  const doc = parseTopology(`sheet: {nodeContent: card}
nodes:
  r1: {class: router, ports: [a]}
  sw1: {class: tbr, ports: [a]}
  srv1: {class: rr, ports: [a]}
  isp1: {class: provider, ports: [a]}
  star1: {class: custom, icon: star-unknown, ports: [a]}
links:
  - [r1.a, sw1.a]
  - [sw1.a, srv1.a]
  - [srv1.a, isp1.a]
  - [isp1.a, star1.a]
`);
  const drawing = autoLayout(doc, { fast: true }).recommended.drawing;

  it('exports all five profile icons as stencils on nodes (butt cap) and legend swatches (round cap)', () => {
    const xml = renderAutoDrawio(drawing, 'auto', doc);
    expect(xml).not.toContain('data:image/svg+xml');
    const root = parseXml(xml);
    const objects = Array.from(root.getElementsByTagName('object'));
    const cells = Array.from(root.getElementsByTagName('mxCell'));
    const palette = paint('auto', 'drawio');

    const expectedNodes: readonly [string, string][] = [
      ['r1', 'router'],
      ['sw1', 'switch'],
      ['srv1', 'server'],
      ['isp1', 'cloud'],
      ['star1', 'default'],
    ];

    for (const [nodeId, iconKey] of expectedNodes) {
      const obj = objects.find(o => o.getAttribute('id') === `pg-icon~${nodeId}`);
      expect(obj, `pg-icon~${nodeId}`).toBeDefined();
      expect(obj!.getAttribute('pg-kind')).toBe('node-icon');
      expect(obj!.getAttribute('pg-of')).toBe(nodeId);
      const cell = obj!.getElementsByTagName('mxCell')[0]!;
      const st = parseStyle(cell.getAttribute('style') ?? '');
      const body = drawing.items.find(b => b.id === nodeId)!;
      expect(st.shape).toBe(iconStencilShape(iconKey, 'butt'));
      const stencilXml = decodeStencil(st.shape!);
      expect(stencilXml).toBe(iconStencilXml(iconKey, 'butt'));
      expect(stencilXml).not.toContain('<linecap');
      expect(st.fillColor).toBe(palette.tile(body));
      expect(st.strokeColor).toBe(palette.glyph);
      expect(st.aspect).toBe('fixed');
      expect(st.points).toBe('[]');
      // The keys of a part of a node: a drag moves the node, and a person can edit and recolour the icon.
      expect([st.movable, st.resizable, st.rotatable, st.editable, st.connectable, st.part]).toEqual(['0', '0', '0', undefined, '0', '1']);
    }

    const expectedLegend: readonly [string, string, string][] = [
      ['pg-legendSwatch~symbol:provider', 'cloud', 'isp1'],
      ['pg-legendSwatch~symbol:router', 'router', 'r1'],
      ['pg-legendSwatch~symbol:tbr', 'switch', 'sw1'],
      ['pg-legendSwatch~symbol:rr', 'server', 'srv1'],
      ['pg-legendSwatch~symbol:custom', 'default', 'star1'],
    ];
    for (const [swatchId, iconKey, nodeId] of expectedLegend) {
      const cell = cells.find(c => c.getAttribute('id') === swatchId);
      expect(cell, swatchId).toBeDefined();
      const st = parseStyle(cell!.getAttribute('style') ?? '');
      const body = drawing.items.find(b => b.id === nodeId)!;
      expect(st.shape).toBe(iconStencilShape(iconKey, 'round'));
      const stencilXml = decodeStencil(st.shape!);
      expect(stencilXml).toBe(iconStencilXml(iconKey, 'round'));
      expect(stencilXml).toContain('<linecap cap="round"/>');
      expect(st.fillColor).toBe(palette.tile(body));
      expect(st.strokeColor).toBe(palette.glyph);
      expect(st.aspect).toBe('fixed');
      expect(st.points).toBe('[]');
    }
  });

  it.each<AutoTheme>(['light', 'dark', 'print', 'classic'])('writes the same colour on both sides of light-dark() for single-mode theme %s', theme => {
    const xml = renderAutoDrawio(drawing, theme, doc);
    expect(xml).not.toContain('data:image/svg+xml');
    const root = parseXml(xml);
    const palette = paint(theme, 'drawio');
    const r1 = drawing.items.find(b => b.id === 'r1')!;
    const iconCell = Array.from(root.getElementsByTagName('object'))
      .find(o => o.getAttribute('id') === 'pg-icon~r1')!
      .getElementsByTagName('mxCell')[0]!;
    const iconStyle = parseStyle(iconCell.getAttribute('style') ?? '');
    const swatchCell = Array.from(root.getElementsByTagName('mxCell'))
      .find(c => c.getAttribute('id') === 'pg-legendSwatch~symbol:router')!;
    const swatchStyle = parseStyle(swatchCell.getAttribute('style') ?? '');

    for (const st of [iconStyle, swatchStyle]) {
      expect(st.fillColor).toBe(palette.tile(r1));
      expect(st.strokeColor).toBe(palette.glyph);
      const fillMatch = /^light-dark\((#[0-9a-f]{6}),(#[0-9a-f]{6})\)$/i.exec(st.fillColor ?? '');
      const strokeMatch = /^light-dark\((#[0-9a-f]{6}),(#[0-9a-f]{6})\)$/i.exec(st.strokeColor ?? '');
      expect(fillMatch).not.toBeNull();
      expect(fillMatch![1]).toBe(fillMatch![2]);
      expect(strokeMatch).not.toBeNull();
      expect(strokeMatch![1]).toBe(strokeMatch![2]);
    }
  });

  it('keeps cisco19 shapes for cisco-supported icons and uses the vector star fallback for unknown names', () => {
    const xml = renderAutoDrawio(drawing, 'auto', doc, { icons: 'cisco19' });
    expect(xml).not.toContain('data:image/svg+xml');
    const root = parseXml(xml);
    const iconOf = (id: string) => parseStyle(
      Array.from(root.getElementsByTagName('object'))
        .find(o => o.getAttribute('id') === `pg-icon~${id}`)!
        .getElementsByTagName('mxCell')[0]!
        .getAttribute('style') ?? '',
    );
    expect(iconOf('r1').shape).toBe('mxgraph.cisco19.rect');
    expect(iconOf('r1').prIcon).toBe('router');
    expect(iconOf('sw1').prIcon).toBe('l2_switch');
    expect(iconOf('srv1').prIcon).toBe('server');
    expect(iconOf('isp1').shape).toBe('cloud');
    // Unknown/star icon has no cisco19 badge and falls back to the native vector star stencil (butt on node, round in legend).
    expect(iconOf('star1').shape).toBe(iconStencilShape('default', 'butt'));
    const legendStar = parseStyle(
      Array.from(root.getElementsByTagName('mxCell'))
        .find(c => c.getAttribute('id') === 'pg-legendSwatch~symbol:custom')!
        .getAttribute('style') ?? '',
    );
    expect(legendStar.shape).toBe(iconStencilShape('default', 'round'));
  });

  it('keeps icons and legend tiles palette-only even when author CSS names .node-icon or .icon-tile', () => {
    const cssDoc = parse(readFileSync(join(ROOT, 'goldens/synthetic/drawio-author-css.yaml'), 'utf8'));
    const cssDrawing = autoLayout(cssDoc, { fast: true }).recommended.drawing;
    const xml = renderAutoDrawio(cssDrawing, 'auto', cssDoc);
    const root = parseXml(xml);
    const palette = paint('auto', 'drawio');

    // goldens/synthetic/drawio-author-css.yaml has `.node-icon { fill: none; stroke-linecap: square; }`,
    // which must not override the stencil tile fill or glyph stroke.
    const core1Body = cssDrawing.items.find(b => b.id === 'core-1')!;
    const core1Icon = Array.from(root.getElementsByTagName('object'))
      .find(o => o.getAttribute('id') === 'pg-icon~core-1')!
      .getElementsByTagName('mxCell')[0]!;
    const st = parseStyle(core1Icon.getAttribute('style') ?? '');
    expect(st.shape).toBe(iconStencilShape('router', 'butt'));
    expect(st.fillColor).toBe(palette.tile(core1Body));
    expect(st.fillColor).not.toBe('none');
    expect(st.strokeColor).toBe(palette.glyph);

    // Extra stylesheet targeting .node-icon, .icon-tile, and .pg-tile must also leave icons and legend swatches palette-only.
    const extraCssDoc = {
      ...cssDoc,
      css: `${cssDoc.css ?? ''}\n.node-icon { fill: none; stroke: #00ff00; }\n.icon-tile { fill: #ff0000; }\n.pg-tile { fill: #0000ff; }\n`,
    };
    const extraXml = renderAutoDrawio(cssDrawing, 'auto', extraCssDoc);
    const extraRoot = parseXml(extraXml);
    const extraIcon = Array.from(extraRoot.getElementsByTagName('object'))
      .find(o => o.getAttribute('id') === 'pg-icon~core-1')!
      .getElementsByTagName('mxCell')[0]!;
    const extraSt = parseStyle(extraIcon.getAttribute('style') ?? '');
    expect(extraSt.fillColor).toBe(palette.tile(core1Body));
    expect(extraSt.strokeColor).toBe(palette.glyph);
    const routerSwatch = Array.from(extraRoot.getElementsByTagName('mxCell'))
      .find(c => c.getAttribute('id') === 'pg-legendSwatch~symbol:router')!;
    const swatchSt = parseStyle(routerSwatch.getAttribute('style') ?? '');
    expect(swatchSt.fillColor).toBe(palette.tile(core1Body));
    expect(swatchSt.strokeColor).toBe(palette.glyph);
  });
});
