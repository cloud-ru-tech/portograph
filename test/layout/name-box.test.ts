import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { drawio, layout, parse, score } from '../../src/index.js';
import type { LayoutModel, Rect } from '../../src/index.js';
import { PLACEMENT_EPS } from '../../src/layout/tolerance.js';
import { sceneCounters } from '../../src/score/scene.js';
import { NODE_CONTENT_GEOMETRY } from '../../src/theme/content.js';
import { flatCells } from '../render/drawio-cells.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { createAttempt } from './phase-two-fixture.js';

/**
 * Field-2026-12 ticket 11: a node reserves its name box against its own port pills. Stage 3 sizes each face
 * with the content inset of `contentInsets` (the padding, or half the widest named pill on the face plus the
 * content gap), so a long vertical pill on a top or bottom face grows the node and does not cover its name.
 */
const FIXTURE = readFileSync(new URL('../../goldens/synthetic/a-node-reserves-its-name-box-against-its-own-pills.yaml', import.meta.url), 'utf8');
const CARD = FIXTURE.replace(/^profile: network$/m, 'profile: network\nlayout: { nodeContent: card }');

const run = (yaml: string): Promise<LayoutModel> =>
  layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });

/** The gap between two boxes: the larger of the x and the y distance, 0 when they touch or overlap. */
const gap = (a: Rect, b: Rect): number => Math.max(0,
  b.x - (a.x + a.width), a.x - (b.x + b.width), b.y - (a.y + a.height), a.y - (b.y + b.height));

const nameOf = (model: LayoutModel, id: string) => model.labels.find(label => label.role === 'node'
  && label.owner.kind === 'node' && label.owner.id === id && !label.omitted && label.bounds !== undefined);

/** Every node with a name, and its named pills: the pairs the rule is about. */
function ownPairs(model: LayoutModel): { node: string; name: Rect; pills: Rect[] }[] {
  return Object.values(model.nodes).flatMap(node => {
    const name = nameOf(model, node.id);
    const pills = node.ports.filter(port => port.pill !== undefined && port.ref.anonymous !== true).map(port => port.pill!.bounds);
    return name === undefined || pills.length === 0 ? [] : [{ node: node.id, name: name.bounds!, pills }];
  });
}

// draw.io (drawio-desktop, measured; see test/render/drawio.test.ts 'node text'): a top-aligned plain label's
// first baseline is at `spacing (2) + baseSpacingTop (5) + spacingTop + fontSize - 1` below the shape's top.
// A centred label moves by half of `spacingLeft - spacingRight`; a left-aligned one starts `spacing + spacingLeft` in.
const DRAWIO_TOP = 7, DRAWIO_SPACING = 2;
// Verdana's own ascent, stated here so the expected box does not come from the code under test.
const UNITS_PER_EM = 2048, ASCENT = 2059;

interface Cell { style: Record<string, string>; geometry: Record<string, string>; offset?: { x: number; y: number }; parent?: string }

function cells(xml: string): Map<string, Cell> {
  const found = new Map<string, Cell>();
  for (const match of flatCells(xml).matchAll(/<mxCell\b([^>]*?)(\/>|>([\s\S]*?)<\/mxCell>)/g)) {
    const attributes: Record<string, string> = {};
    for (const pair of match[1]!.matchAll(/([\w:-]+)="([^"]*)"/g)) attributes[pair[1]!] = pair[2]!;
    const body = match[3] ?? '';
    const geometry: Record<string, string> = {};
    const tag = /<mxGeometry\b([^>]*)/.exec(body);
    if (tag) for (const pair of tag[1]!.matchAll(/([\w:-]+)="([^"]*)"/g)) geometry[pair[1]!] = pair[2]!;
    const offset = /<mxPoint x="([^"]*)" y="([^"]*)" as="offset"\/>/.exec(body);
    const style = Object.fromEntries((attributes['style'] ?? '').split(';').filter(Boolean)
      .map(item => item.split('=') as [string, string]).filter(pair => pair.length === 2));
    if (attributes['id'] !== undefined) {
      found.set(attributes['id'], { style, geometry, ...(attributes['parent'] ? { parent: attributes['parent'] } : {}),
        ...(offset ? { offset: { x: Number(offset[1]), y: Number(offset[2]) } } : {}) });
    }
  }
  return found;
}

/** Where draw.io draws a node's name, in the node's own frame, from the node cell's style alone. */
function drawioName(cell: Cell, width: number, name: Rect, fontSize: number): Rect {
  const style = cell.style, number = (key: string): number => Number(style[key] ?? 0);
  const baseline = DRAWIO_TOP + number('spacingTop') + fontSize - 1;
  const top = baseline - ASCENT * fontSize / UNITS_PER_EM;
  const x = style['align'] === 'left'
    ? DRAWIO_SPACING + number('spacingLeft')
    : width / 2 + (number('spacingLeft') - number('spacingRight')) / 2 - name.width / 2;
  return { x, y: top, width: name.width, height: name.height };
}

/** A pill cell in its node's frame: draw.io places a child at its relative fraction of the parent plus its offset. */
function drawioPill(cell: Cell, node: { width: number; height: number }): Rect {
  const geometry = cell.geometry, number = (key: string): number => Number(geometry[key] ?? 0);
  return { x: number('x') * node.width + (cell.offset?.x ?? 0), y: number('y') * node.height + (cell.offset?.y ?? 0),
    width: number('width'), height: number('height') };
}

describe('a node reserves its name box against its own pills (field-2026-12 ticket 11)', () => {
  for (const [variant, yaml] of [['stacked', FIXTURE], ['card', CARD]] as const) {
    it(`no own pill covers the name, and each clears it by the content gap (${variant})`, async () => {
      const model = await run(yaml);
      const own = sceneCounters(model).pillOverNodeName.filter(([pill, node]) => pill.startsWith(`${node}.`));
      expect(own).toEqual([]);
      const pairs = ownPairs(model);
      // Every node of the fixture has a name and a long vertical pill.
      expect(pairs.map(pair => pair.node).sort()).toEqual(['core-a', 'core-b', 'edge-wide', 'leaf-a', 'leaf-b', 'leaf-c']);
      for (const { node, name, pills } of pairs) {
        for (const pill of pills) {
          expect(pill.height, `${node}: the fixture's pills are vertical and long`).toBeGreaterThan(60);
          expect(gap(name, pill), `${node}: name to own pill`).toBeGreaterThanOrEqual(NODE_CONTENT_GEOMETRY.contentGap - PLACEMENT_EPS);
        }
      }
      expect(score(model).snapshot.passed).toBe(true);
    }, 60000);

    it(`the draw.io name cell clears its own pill cells by the content gap (${variant})`, async () => {
      const model = await run(yaml);
      const all = cells(drawio(model, { theme: 'light' }));
      let checked = 0;
      for (const { node, name } of ownPairs(model)) {
        const cell = all.get(`pg-node~${node}`)!;
        const size = { width: Number(cell.geometry['width']), height: Number(cell.geometry['height']) };
        const label = nameOf(model, node)!;
        const drawn = drawioName(cell, size.width, name, Number(cell.style['fontSize']));
        // draw.io draws the name where the model measured it.
        const bounds = model.nodes[node]!.bounds!;
        expect(drawn.x + bounds.x).toBeCloseTo(label.bounds!.x, 6);
        expect(drawn.y + bounds.y).toBeCloseTo(label.bounds!.y, 6);
        const pills = [...all.entries()].filter(([id, item]) => id.startsWith(`pg-port~${node}~`) && item.parent === `pg-node~${node}`);
        expect(pills.length).toBe(model.nodes[node]!.ports.filter(port => port.pill !== undefined).length);
        for (const [id, pill] of pills) {
          expect(gap(drawn, drawioPill(pill, size)), `${id} against the name of ${node}`)
            .toBeGreaterThanOrEqual(NODE_CONTENT_GEOMETRY.contentGap - PLACEMENT_EPS);
          checked++;
        }
      }
      expect(checked).toBe(Object.values(model.nodes).reduce((sum, node) => sum + node.ports.length, 0));
    }, 60000);
  }
});
