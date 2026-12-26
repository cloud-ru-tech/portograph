import { describe, expect, it, afterEach } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { deflateRawSync } from 'node:zlib';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { parseInput } from '../src/parse.js';
import { checkLayoutText } from '../src/layout-file/check.js';
import { stringifyLayout } from '../src/layout-file/serialize.js';
import { routeLayout } from '../src/route/index.js';
import { renderDrawio } from '../src/render/drawio.js';
import { importDrawio } from '../src/drawio-import/index.js';
import type { InputDocument } from '../src/schema.js';

const FIXTURE = 'test/fixtures/drawio-import';
const fixtureInput = () => parseInput(readFileSync(`${FIXTURE}/input.yaml`, 'utf8'));
const fixtureLayout = () => readFileSync(`${FIXTURE}/layout.yaml`, 'utf8');

/** Export a layout as the render command does. */
async function exportDrawio(input: InputDocument, layoutText: string, legend = true): Promise<string> {
  const check = checkLayoutText(input, layoutText);
  expect(check.errors).toEqual([]);
  const routed = await routeLayout(input, check.resolved!);
  expect(routed.errors).toEqual([]);
  return renderDrawio(input, routed.geometry, routed.routes, { layout: layoutText, legend });
}

/** The centre of a channel band in drawio coordinates (the export adds an offset to the geometry). */
async function channelAt(input: InputDocument, layoutText: string, edit: Edit, name: string): Promise<number> {
  const routed = await routeLayout(input, checkLayoutText(input, layoutText).resolved!);
  const node = routed.geometry.nodes[0]!, box = edit.box(node.id);
  const offset = name.startsWith('h') ? box.y - node.box.y : box.x - node.box.x;
  const channel = routed.geometry.channels.find(c => c.name === name)!;
  return channel.start + channel.size / 2 + offset;
}

/** A small drawio editor for the tests: the owner's edits are changes of cell attributes. */
class Edit {
  readonly doc: Document;
  constructor(xml: string) { this.doc = new DOMParser().parseFromString(xml, 'text/xml') as unknown as Document; }
  /** The mxCell of an id; the id can be on a UserObject wrapper. */
  cell(id: string): Element {
    const all = Array.from(this.doc.getElementsByTagName('*'));
    const owner = all.find(e => e.getAttribute('id') === id);
    if (!owner) throw new Error(`no cell ${id}`);
    return owner.tagName === 'mxCell' ? owner : owner.getElementsByTagName('mxCell')[0]!;
  }
  geometry(id: string): Element { return this.cell(id).getElementsByTagName('mxGeometry')[0]!; }
  /** The text of a cell: the `label` of an object wrapper, or the `value` of a bare mxCell. */
  textOf(id: string): string | null { const o = this.owner(id); return o.getAttribute(o.tagName === 'mxCell' ? 'value' : 'label'); }
  setText(id: string, value: string): this { const o = this.owner(id); o.setAttribute(o.tagName === 'mxCell' ? 'value' : 'label', value); return this; }
  private owner(id: string): Element {
    const found = Array.from(this.doc.getElementsByTagName('*')).find(e => e.getAttribute('id') === id);
    if (!found) throw new Error(`no cell ${id}`);
    return found;
  }
  /** The absolute box of a vertex: the parent vertices add their x and y. */
  box(id: string): { x: number; y: number; w: number; h: number } {
    const g = this.geometry(id);
    let x = Number(g.getAttribute('x') ?? 0), y = Number(g.getAttribute('y') ?? 0);
    for (let p = this.cell(id).getAttribute('parent'); p && p !== 'pg:sheet' && p !== 'pg:root';) {
      const pg = this.geometry(p); x += Number(pg.getAttribute('x') ?? 0); y += Number(pg.getAttribute('y') ?? 0);
      p = this.cell(p).getAttribute('parent');
    }
    return { x, y, w: Number(g.getAttribute('width')), h: Number(g.getAttribute('height')) };
  }
  move(id: string, dx: number, dy: number): this {
    const g = this.geometry(id);
    g.setAttribute('x', String(Number(g.getAttribute('x') ?? 0) + dx));
    g.setAttribute('y', String(Number(g.getAttribute('y') ?? 0) + dy));
    return this;
  }
  /** Move a vertex so that its centre is at an absolute point. */
  centreAt(id: string, cx: number, cy: number): this {
    const b = this.box(id);
    return this.move(id, cx - (b.x + b.w / 2), cy - (b.y + b.h / 2));
  }
  style(id: string, values: Record<string, string | number>): this {
    const cell = this.cell(id);
    const map = new Map((cell.getAttribute('style') ?? '').split(';').filter(Boolean).map(kv => kv.split('=') as [string, string]));
    for (const [k, v] of Object.entries(values)) map.set(k, String(v));
    cell.setAttribute('style', [...map].map(([k, v]) => `${k}=${v}`).join(';') + ';');
    return this;
  }
  /** Replace the waypoints of an edge (absolute points). */
  waypoints(id: string, points: [number, number][]): this {
    const g = this.geometry(id);
    for (const a of Array.from(g.getElementsByTagName('Array'))) g.removeChild(a);
    if (points.length) {
      const array = this.doc.createElement('Array'); array.setAttribute('as', 'points');
      for (const [x, y] of points) { const p = this.doc.createElement('mxPoint'); p.setAttribute('x', String(x)); p.setAttribute('y', String(y)); array.appendChild(p); }
      g.appendChild(array);
    }
    return this;
  }
  text(): string { return new XMLSerializer().serializeToString(this.doc as never); }
}

const centre = (b: { x: number; y: number; w: number; h: number }) => [b.x + b.w / 2, b.y + b.h / 2] as const;
/** The value of one entry of the layout text; `section` selects the section when a key is in two sections. */
const line = (text: string, key: string, section?: string) => {
  const lines = text.split('\n'), from = section === undefined ? 0 : lines.indexOf(`${section}:`);
  return lines.slice(from).find(l => l.startsWith(`  ${key}:`))?.slice(key.length + 4);
};

/** Each import result must pass the layout check (review 13). */
function valid(input: InputDocument, layout: string): void {
  expect(checkLayoutText(input, layout).errors).toEqual([]);
}
const sheet = (groups: string, nodes: string, links: string) => parseInput(`portograf: 1\ngroups: {${groups}}\nnodes:\n${nodes}\nlinks:\n${links || '  []'}\n`);

describe('drawio export carries the layout', () => {
  it('puts the layout file text on the root cell', async () => {
    const input = fixtureInput();
    const xml = await exportDrawio(input, fixtureLayout());
    const root = new Edit(xml).doc.getElementsByTagName('UserObject');
    const owner = Array.from(root).find(e => e.getAttribute('id') === 'pg:root')!;
    expect(owner.getAttribute('pg-layout')).toBe(fixtureLayout());
    expect(owner.getAttribute('pg-node-whitespace')).toBe('nowrap');
  });

  it('reports an owner enabling node wrapping on a new export', async () => {
    const input = fixtureInput();
    input.nodes.b!.label = 'Distribution switch of the east wing';
    const edit = new Edit(await exportDrawio(input, fixtureLayout())).style('b', {whiteSpace: 'wrap'});
    const {reports} = await importDrawio(input, edit.text());
    expect(reports).toEqual([expect.stringContaining('style b: whiteSpace=wrap')]);
  });
});

describe('hand exports before node label wrapping', () => {
  // Both files came from 0.7.0. Measuring x with automatic breaks would also
  // change the tracks spanned by the filled node below it.
  const fixture = 'test/fixtures/review-07/fill-order-ab';
  const input = () => parseInput(readFileSync(`${fixture}.input.yaml`, 'utf8'));
  const layout = readFileSync(`${fixture}.layout.yaml`, 'utf8');

  it.each(['pre-wrap', 'pre-wrap-no-legend'])('keeps the carried layout of %s without edits', async file => {
    const doc = input();
    const result = await importDrawio(doc, readFileSync(`${FIXTURE}/${file}.drawio`, 'utf8'));
    expect(result).toEqual({layout, reports: [], errors: []});
    expect(doc).toEqual(input());
  });

  it('still finds a move of the long node into the row below filled', async () => {
    const edit = new Edit(readFileSync(`${FIXTURE}/pre-wrap.drawio`, 'utf8')).move('x', 0, 130);
    const result = await importDrawio(input(), edit.text());
    expect(result).toEqual({layout: layout.replace('x: 1 3', 'x: 3 3'), reports: [], errors: []});
  });

  it('compares the result with the original wrap style after a style edit', async () => {
    const edit = new Edit(readFileSync(`${FIXTURE}/pre-wrap.drawio`, 'utf8')).style('x', {whiteSpace: 'nowrap'});
    const result = await importDrawio(input(), edit.text());
    expect(result).toEqual({layout, reports: [expect.stringContaining('style x: whiteSpace=nowrap')], errors: []});
  });
});

describe('import-drawio round trip', () => {
  const sheets = readdirSync('testset').filter(s => s !== 'transport' && existsSync(`testset/${s}/input.yaml`) && existsSync(`layouts/${s}`));
  for (const sheet of sheets) {
    for (const file of readdirSync(`layouts/${sheet}`).filter(f => f.endsWith('.layout.yaml'))) {
      // Property: an export without an edit imports with no report, with and without the legend.
      for (const legend of [true, false]) it(`${sheet}/${file}${legend ? '' : ' --no-legend'}: no edit gives the same layout and no report`, async () => {
        const input = parseInput(readFileSync(`testset/${sheet}/input.yaml`, 'utf8'));
        const text = readFileSync(`layouts/${sheet}/${file}`, 'utf8');
        const canonical = stringifyLayout(checkLayoutText(input, text).resolved!);
        const result = await importDrawio(input, await exportDrawio(input, text, legend));
        expect(result.errors).toEqual([]);
        expect(result.reports).toEqual([]);
        expect(result.layout).toBe(canonical);
      });
    }
  }
});

describe('import-drawio group ports', () => {
  const file = 'test/fixtures/group-ports/import-keeps-frame-slots';
  const input = parseInput(readFileSync(file + '.yaml', 'utf8'));
  const layout = readFileSync(file + '.layout.yaml', 'utf8');
  const editor = async () => new Edit(await exportDrawio(input, layout));
  const a = 'pg:port:rack.jack#1', b = 'pg:port:rack.jack#2', spare = 'pg:port:rack.spare#1';
  const read = async (edit: Edit) => {
    const r = await importDrawio(input, edit.text());
    valid(input, r.layout);
    return r;
  };

  it('keeps the canonical bytes of a passage through a frame with aligned and idle ports', async () => {
    expect(await read(await editor())).toEqual({ layout, reports: [], errors: [] });
  });

  it('keeps the carried text with comments and flow mappings, also with no member nodes', async () => {
    const doc = parseInput('portograph: 3\ngroups: {rack: {ports: [p, q]}}\nnodes: {}\nlinks: []\n');
    const text = '# empty frame\nlayout: 1\nnodes: {}\ngroups: {rack: 1-3 1-2}\nports: {rack: S p - q}\nlinks: {}\n';
    const xml = await exportDrawio(doc, text, false);
    expect(await importDrawio(doc, xml)).toEqual({ layout: text, reports: [], errors: [] });
  });

  it.each(['P P h1', 'P P h2'])('keeps a loop and a link inside one frame (%s)', async route => {
    const doc = sheet('rack: {ports: [p, q, r]}', '  a: {group: rack}', '  - [rack.p, rack.p, {id: loop}]\n  - [rack.q, rack.r, {id: cross}]');
    const text = 'layout: 1\nnodes: {a: 2 2}\ngroups: {rack: 1-3 1-3}\nports: {rack: W p N q S r}\nlinks: {loop: ' + route + ', cross: P P v2}\n';
    const xml = await exportDrawio(doc, text);
    expect(await importDrawio(doc, xml)).toEqual({ layout: text, reports: [], errors: [] });
  });

  it.each(['inner', 'n'])('names only the dragged item %s and every parent it left', async id => {
    const doc = sheet('w: {}, outer: {parent: w, ports: [up]}, inner: {parent: outer}',
      '  a: {group: w}\n  k: {group: outer}\n  n: {group: inner}\n  z: {group: w}', '  - [a, k, {id: l}]');
    const text = 'layout: 1\nnodes: {a: 1 1, k: 1 2, n: 2 2, z: 5 4}\nports: {outer: W up}\nlinks: {l: E W}\n';
    const xml = await exportDrawio(doc, text);
    if (id === 'inner') {
      // Only the carried member's centre is outside the parent at this distance.
      const partial = await importDrawio(doc, new Edit(xml).move(id, 0, 60).text());
      expect(partial.reports).toEqual([expect.stringMatching(/^place inner: .*outside frame outer/)]);
    }
    const edit = new Edit(xml).move(id, 0, 200);
    const r = await importDrawio(doc, edit.text());
    expect(line(r.layout, 'n')).toBe('4 2');
    expect(r.reports).toEqual([expect.stringMatching(new RegExp('^place ' + id + ': .*outside frame outer'))]);
    if (id === 'n') expect(r.reports[0]).toContain('outside frame inner only in drawio');
  });

  it.each(['inner', 'n'])('names the crossing and the lost width of %s on the same line', async id => {
    const doc = sheet('outer: {ports: [up]}, inner: {parent: outer}',
      '  k: {group: outer}\n  n: {group: inner}', '');
    const text = 'layout: 1\nnodes: {k: 1 1, n: 2 1}\nports: {outer: W up}\nlinks: {}\n';
    const edit = new Edit(await exportDrawio(doc, text)).move(id, 0, 200);
    edit.geometry(id).setAttribute('width', String(edit.box(id).w + (id === 'inner' ? 200 : 10)));
    const r = await importDrawio(doc, edit.text());
    const size = id === 'inner' ? 'right edge snapped back' : 'px in drawio, but .* px in the layout';
    expect(r.reports).toEqual([expect.stringMatching(new RegExp('^place ' + id + ': .*outside frame outer.*' + size))]);
    expect(r.reports[0]).not.toContain('vertical move');
  });

  it('compares the absolute column after separate drags of a frame and its child', async () => {
    const doc = sheet('w: {}, outer: {parent: w, ports: [up]}, inner: {parent: outer, ports: [ip]}',
      '  a: {group: w}\n  b: {group: w}\n  c: {group: w}\n  d: {group: w}\n  e: {group: w}\n  k: {group: outer}\n  n: {group: inner}', '');
    const text = 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 1 3, d: 1 4, e: 1 5, k: 3 2, n: 2 2}\ngroups: {outer: 2-3 2-4, inner: 2 2}\nports: {outer: W up, inner: S ip}\nlinks: {}\n';
    const edit = new Edit(await exportDrawio(doc, text));
    const x = (id: string) => centre(edit.box(id))[0];
    edit.move('outer', x('c') - x('b'), 0).move('inner', x('d') - x('c'), 0);
    const r = await importDrawio(doc, edit.text());
    expect(line(r.layout, 'n')).toBe('2 4');
    expect(r.reports).toEqual([]);
    edit.move('inner', x('c') - x('d') + 20, 0);
    expect((await importDrawio(doc, edit.text())).reports).toEqual([expect.stringMatching(/^frame inner: the horizontal move snapped back/)]);
  });

  it('checks a local child drag even when the parent moves the other way', async () => {
    const edit = (await editor()).move('rack', 260, 0).move('tray', -260, 0);
    const r = await read(edit);
    expect(r.reports).toContainEqual(expect.stringMatching(/^place tray: .*outside frame rack/));
    expect(r.reports.join()).not.toContain('place fan:');
  });

  it('compares a node move inside a plain frame and a drag through its edge on a sheet with an idle port', async () => {
    const doc = sheet('w: {}, idle: {parent: w, ports: [up]}, plain: {parent: w}',
      '  a: {group: w}\n  i: {group: idle}\n  m: {group: plain}\n  n: {group: plain}\n  z: {group: w}', '');
    const text = 'layout: 1\nnodes: {a: 1 1, i: 3 1, m: 1 2, n: 2 2, z: 3 4}\nports: {idle: W up}\nlinks: {}\n';
    const edit = new Edit(await exportDrawio(doc, text));
    expect((await importDrawio(doc, edit.move('m', 5, 3).text())).reports).toEqual([]);
    const r = await importDrawio(doc, edit.move('m', 145, -3).text());
    expect(r.reports).toEqual([expect.stringMatching(/^place m: .*outside frame plain/)]);
  });

  it('reports the frame carrying a member onto another node', async () => {
    const doc = sheet('w: {}, site: {parent: w, ports: [up]}',
      '  a: {group: w}\n  m: {group: site}\n  n: {group: site}\n  z: {group: w}', '');
    const text = 'layout: 1\nnodes: {a: 1 3, m: 1 1, n: 2 1, z: 3 4}\nports: {site: N up}\nlinks: {}\n';
    const edit = new Edit(await exportDrawio(doc, text));
    edit.move('site', centre(edit.box('a'))[0] - centre(edit.box('m'))[0], 0);
    const r = await importDrawio(doc, edit.text());
    expect(r.reports.join()).toMatch(/(?:place|revert) site: .*a .*inside frame site/);
    expect(r.reports.join()).not.toContain('place m:');
  });

  it('names the cell of a reverted node after another move renumbers the columns', async () => {
    const doc = sheet('w: {}, site: {parent: w, ports: [up]}',
      '  a: {group: w}\n  m: {group: site}\n  n: {group: site}\n  z: {group: w}', '');
    const text = 'layout: 1\nnodes: {a: 1 1, m: 1 2, n: 3 2, z: 4 4}\nports: {site: N up}\nlinks: {}\n';
    const edit = new Edit(await exportDrawio(doc, text)), [x, y] = centre(edit.box('m'));
    edit.centreAt('a', x, (y + centre(edit.box('n'))[1]) / 2).move('z', -500, 0);
    const r = await importDrawio(doc, edit.text());
    expect(line(r.layout, 'a')).toBe('1 3');
    expect(r.reports).toContainEqual(expect.stringMatching(/^revert a: .*cell 1 3/));
  });

  it.each([0, 5, 15])('accepts a whole frame moved one column plus %i px without testing the margins', async extra => {
    const doc = sheet('w: {}, site: {parent: w, ports: [up]}',
      '  a: {group: w}\n  b: {group: w}\n  c: {group: w}\n  d: {group: w}\n  m: {group: site}', '  - [a, site.up, {id: l}]');
    const text = 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 1 3, d: 5 4, m: 3 2}\nports: {site: W up}\nlinks: {l: S P}\n';
    const edit = new Edit(await exportDrawio(doc, text));
    edit.move('site', centre(edit.box('c'))[0] - centre(edit.box('b'))[0] + extra, 0);
    const r = await importDrawio(doc, edit.text());
    expect(line(r.layout, 'm')).toBe('3 3');
    expect(r.reports).toEqual([]);
    // A height change still tests the bottom edge, never the translated left and right edges.
    edit.geometry('site').setAttribute('height', String(edit.box('site').h + 6));
    expect((await importDrawio(doc, edit.text())).reports).toEqual([expect.stringMatching(/^frame site: the bottom edge snapped back\./)]);
  });

  it('keeps the original row while moving a frame sideways and resizing its top', async () => {
    const doc = sheet('w: {}, site: {parent: w, ports: [up]}',
      '  a: {group: w}\n  b: {group: w}\n  c: {group: w}\n  d: {group: w}\n  m: {group: site}', '  - [a, site.up, {id: l}]');
    const text = 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 1 3, d: 5 4, m: 3 2}\nports: {site: W up}\nlinks: {l: S P}\n';
    const edit = new Edit(await exportDrawio(doc, text));
    edit.move('site', centre(edit.box('c'))[0] - centre(edit.box('b'))[0], -102);
    edit.geometry('site').setAttribute('height', String(edit.box('site').h + 102));
    const r = await importDrawio(doc, edit.text());
    expect(line(r.layout, 'm')).toBe('3 3');
    expect(line(r.layout, 'site', 'groups')).toBe('2-3 3');
  });

  it('reports an interior edge snapped back onto its renumbered track', async () => {
    const doc = sheet('w: {}, site: {parent: w, ports: [up]}',
      '  a: {group: w}\n  m: {group: site}\n  z: {group: w}', '');
    const text = 'layout: 1\nnodes: {a: 1 1, m: 2 2, z: 3 4}\nports: {site: N up}\nlinks: {}\n';
    const edit = new Edit(await exportDrawio(doc, text)).move('a', -250, 0);
    edit.geometry('site').setAttribute('width', String(edit.box('site').w + 4));
    const r = await importDrawio(doc, edit.text());
    expect(line(r.layout, 'm')).not.toBe('2 2');
    expect(r.reports).toContainEqual(expect.stringMatching(/^frame site: the right edge snapped back/));
  });

  it('excludes a refused predecessor from the order on the result side', async () => {
    const edit = (await editor()).move(a, -15, 0).move(b, 0, 4);
    expect((await read(edit)).reports).toEqual([
      expect.stringMatching(/^port .*jack#1: .*off the frame/),
      expect.stringMatching(/^port .*jack#2: .*moved along/),
    ]);
  });

  it('checks overlap only between accepted ports on the same frame', async () => {
    const doc = parseInput('portograph: 3\ngroups: {one: {ports: [p]}, two: {ports: [q]}}\nnodes: {}\nlinks: []\n');
    const text = 'layout: 1\nnodes: {}\ngroups: {one: 1 1, two: 1 3}\nports: {one: W p, two: N q}\nlinks: {}\n';
    const edit = new Edit(await exportDrawio(doc, text)), f = edit.box('one');
    const [x, y] = centre(edit.box('pg:port:two.q#1'));
    edit.move('two', f.x + f.w / 2 - x, f.y - y).centreAt('pg:port:one.p#1', f.x + f.w / 2, f.y);
    const r = await importDrawio(doc, edit.text());
    expect(line(r.layout, 'one', 'ports')).toBe('N p');
    expect(r.reports.join()).not.toContain('overlaps');
  });

  it('uses the frame as the grid origin with a sheet title and no nodes', async () => {
    const doc = parseInput('portograph: 3\ntitle: Empty frames\ngroups: {rack: {ports: [p]}, yard: {}}\nnodes: {}\nlinks: []\n');
    const text = 'layout: 1\nnodes: {}\ngroups: {rack: 1 1, yard: 4 2}\nports: {rack: S p}\nlinks: {}\n';
    const edit = new Edit(await exportDrawio(doc, text));
    const { geometry } = await routeLayout(doc, checkLayoutText(doc, text).resolved!);
    const channel = geometry.channels.find(c => c.name === 'h2')!;
    const bottom = channel.start + channel.size / 2 - geometry.groups.find(g => g.id === 'rack')!.box.y;
    edit.geometry('rack').setAttribute('height', String(bottom));
    const r = await importDrawio(doc, edit.text());
    expect(line(r.layout, 'rack', 'groups')).toBe('1-2 1');
    expect(r.reports).toEqual([]);
    edit.geometry('rack').setAttribute('height', String(bottom + 600));
    const past = await importDrawio(doc, edit.text());
    expect(line(past.layout, 'rack', 'groups')).toBe('1-4 1');
    expect(past.reports).toEqual([]);
  });

  it('tries the sides before auto when only a port moved and the corner no longer fits', async () => {
    const doc = sheet('w: {}, site: {parent: w, ports: [up]}', '  a: {group: w}\n  m: {group: site}', '  - [a, site.up, {id: l}]');
    const text = 'layout: 1\nnodes: {a: 1 1, m: 2 2}\nports: {site: N up}\nlinks: {l: E P corner}\n';
    const edit = new Edit(await exportDrawio(doc, text)), f = edit.box('site');
    edit.centreAt('pg:port:site.up#1', f.x, f.y + f.h / 2);
    const r = await importDrawio(doc, edit.text());
    expect(r.reports).toEqual([expect.stringMatching(/^route l: .*sides E P, without corner/)]);
    expect(line(r.layout, 'l')).toBe('E P');
    await exportDrawio(doc, r.layout);
  });

  it('keeps an independent port edit when a node drag would enclose a foreign member', async () => {
    const doc = sheet('w: {}, site: {parent: w, ports: [up]}', '  a: {group: w}\n  m: {group: site}\n  n: {group: site}', '');
    const text = 'layout: 1\nnodes: {a: 1 2, m: 1 1, n: 2 1}\nports: {site: N up}\nlinks: {}\n';
    const edit = new Edit(await exportDrawio(doc, text)), f = edit.box('site');
    edit.centreAt('pg:port:site.up#1', f.x, f.y + f.h / 2).move('n', 350, 0);
    const r = await importDrawio(doc, edit.text());
    expect(r.reports).toContainEqual(expect.stringMatching(/^revert n: .*outside frame site/));
    expect(r.reports.join()).not.toContain('new port list');
    expect(line(r.layout, 'site', 'ports')).toBe('W up');
  });

  it.each(['height', 'column', 'move', 'vertical'])('reports each lost edge across another edit (%s)', async kind => {
    const doc = sheet('w: {}, site: {parent: w, ports: [up]}',
      '  a: {group: w}\n  b: {group: w}\n  c: {group: w}\n  m: {group: site}', '  - [a, site.up, {id: l}]');
    const text = 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 4 1, m: 2 2}\ngroups: {site: 2 2}\nports: {site: W up}\nlinks: {l: S P}\n';
    const edit = new Edit(await exportDrawio(doc, text)), f = edit.box('site');
    if (kind === 'height') edit.geometry('site').setAttribute('height', String(f.h + 88));
    else edit.move('a', -250, 0);
    if (kind === 'move') edit.move('site', 6, 0);
    else if (kind === 'vertical') edit.move('site', 0, 6);
    else edit.geometry('site').setAttribute('width', String(f.w + 200));
    const r = await importDrawio(doc, edit.text());
    valid(doc, r.layout);
    if (kind === 'height') expect(line(r.layout, 'site', 'groups')).toBe('2-3 2');
    const lost = kind === 'vertical' ? 'vertical move' : kind === 'move' ? 'horizontal move' : 'right edge';
    expect(r.reports).toContainEqual(expect.stringMatching(new RegExp('^frame site: .*' + lost)));
    if (kind === 'height') expect(r.reports.join()).not.toContain('bottom');
  });

  it('moves an empty frame diagonally and retries its port after rejecting the frame', async () => {
    const doc = sheet('w: {}, site: {parent: w, ports: [up]}',
      '  a: {group: w}\n  b: {group: w}\n  c: {group: w}\n  d: {group: w}\n  e: {group: w}', '  - [a, site.up, {id: l}]');
    const text = 'layout: 1\nnodes: {a: 1 1, b: 1 4, c: 4 1, d: 4 4, e: 2 4}\ngroups: {site: 2-4 2-3}\nports: {site: N up}\nlinks: {l: E P}\n';
    const edit = new Edit(await exportDrawio(doc, text)), f = edit.box('site');
    const moved = await importDrawio(doc, edit.move('site', 45, 90).text());
    expect(moved.reports).toContainEqual(expect.stringMatching(/^frame site: .*vertical move.*horizontal move/));
    edit.move('site', -45, -90).centreAt('pg:port:site.up#1', f.x + f.w, f.y + 40).move('site', 500, 0);
    const r = await importDrawio(doc, edit.text());
    valid(doc, r.layout);
    expect(r.reports).toEqual([expect.stringMatching(/^revert site: the new frame.*outside frame w/)]);
    expect(line(r.layout, 'site', 'ports')).toBe('E up');
  });

  it('keeps stationary ports on the resized edge without a port edit', async () => {
    const doc = sheet('w: {}, site: {parent: w, ports: [up, dn]}',
      '  a: {group: w}\n  b: {group: w}\n  m: {group: site}', '  - [site.up, b, {id: l}]');
    const text = 'layout: 1\nnodes: {a: 1 1, b: 2 5, m: 2 2}\ngroups: {site: 2 2}\nports: {site: E up dn}\nlinks: {l: P W}\n';
    const edit = new Edit(await exportDrawio(doc, text));
    edit.geometry('site').setAttribute('width', String(edit.box('site').w + 92));
    const r = await importDrawio(doc, edit.text());
    expect(line(r.layout, 'site', 'groups')).toBe('2 2-3');
    expect(line(r.layout, 'site', 'ports')).toBe('E up dn');
    expect(r.reports).toEqual([]);
  });

  it.each(['site', 'm'])('does not read a resize of %s as a pin or path edit', async id => {
    const doc = sheet('w: {}, site: {parent: w, ports: [up]}', '  a: {group: w}\n  m: {group: site}\n  n: {group: site}',
      '  - [a, site, {id: l}]\n  - [a, m, {id: k}]');
    const text = 'layout: 1\nnodes: {a: 1 1, m: 1 2, n: 2 2}\nports: {site: S up}\nlinks: {l: N N, k: S S h1}\n';
    const edit = new Edit(await exportDrawio(doc, text));
    edit.geometry(id).setAttribute('width', String(edit.box(id).w + 20));
    const r = await importDrawio(doc, edit.text());
    expect(r.reports.join()).not.toMatch(/path |end /);
    if (id === 'm') expect(r.reports).toEqual([expect.stringMatching(/^size m:/)]);
  });

  it('measures a drag by the centre, also when a pill changes size', async () => {
    const edit = await editor(), feed = 'pg:port:rack.feed#1';
    edit.geometry(feed).setAttribute('width', String(edit.box(feed).w + 30));
    edit.move(feed, -15, 0);
    edit.geometry(a).setAttribute('height', String(edit.box(a).h + 8));
    expect((await read(edit)).reports).toEqual([expect.stringMatching(/^port .*jack#1: .*moved along/)]);
    edit.move(a, 0, -4);
    expect((await read(edit)).reports).toEqual([]);
  });

  it('does not count a refused port in the order of the accepted ports', async () => {
    const edit = await editor(), [x, y] = centre(edit.box('pg:port:rack.feed#1'));
    edit.centreAt(a, x + 15, y - 60).centreAt(b, x, y + 50);
    const r = await read(edit);
    expect(line(r.layout, 'rack', 'ports')).toContain('W align feed jack#2');
    expect(r.reports).toEqual([expect.stringMatching(/^port .*jack#1: .*off the frame/)]);
  });

  it('reports the parent drag once and a drag through nested frames once', async () => {
    const edit = (await editor()).move('rack', 6, 0);
    expect((await read(edit)).reports).toEqual([expect.stringMatching(/^frame rack:/)]);
    const doc = parseInput(readFileSync(file + '.yaml', 'utf8').replace('tray: {', 'tray: {ports: [p], '));
    const xml = await exportDrawio(doc, layout.replace('ports:', 'ports:\n  tray: E p'));
    const r = await importDrawio(doc, new Edit(xml).move('fan', 250, 0).text());
    expect(r.reports.filter(t => t.startsWith('place fan:'))).toEqual([expect.stringContaining('rack')]);
  });

  it.each(['rack', 'fan', a])('reports missing geometry on %s', async id => {
    const edit = await editor();
    edit.cell(id).removeChild(edit.geometry(id));
    expect(await read(edit)).toEqual({ layout, reports: [expect.stringContaining(id + ': missing geometry')], errors: [] });
  });

  it('reports missing binding data even if the whole sheet lost the binding', async () => {
    const edit = await editor();
    for (const cell of Array.from(edit.doc.getElementsByTagName('*'))) {
      for (const key of ['pg-schema', 'pg-kind', 'pg-group']) cell.removeAttribute(key);
    }
    expect((await read(edit)).reports).toContainEqual(expect.stringMatching(/^data .*jack#1: .*pg-group/));
  });

  it('ignores a pill from another owner when checking overlap', async () => {
    const edit = await editor(), f = edit.box('rack');
    edit.centreAt(spare, f.x + 65, f.y).centreAt('pg:port:fan.feed#1', f.x + 65, f.y);
    expect((await read(edit)).reports.join()).not.toMatch(/port .*spare#1: .*overlaps/);
  });

  it('does not make a gap from two pills in one slot or a pill near a slot', async () => {
    const edit = await editor(), [x, y] = centre(edit.box(a)), [, z] = centre(edit.box(b));
    edit.centreAt(a, x, z);
    const tie = await read(edit);
    expect(tie.reports).toEqual([expect.stringMatching(/^port .*jack#1: .*overlaps .*jack#2/)]);
    expect(tie.layout).toBe(layout);
    edit.centreAt(a, x, y).centreAt(b, x, (y + z) / 2 + 2);
    expect((await read(edit)).layout).toBe(layout);
  });

  it('trims the leading gap when the first pill leaves but keeps a missing first pill', async () => {
    const edit = await editor(), f = edit.box('rack');
    edit.centreAt(a, f.x + 60, f.y + f.h);
    expect(line((await read(edit)).layout, 'rack', 'ports')).toBe('E jack#2 spare S jack W align feed');
    edit.centreAt(a, f.x + 0.25, f.y);
    expect((await read(edit)).reports).toEqual([expect.stringMatching(/^port .*jack#1: .*corner/)]);
    const cell = edit.cell(a).parentNode!;
    cell.parentNode!.removeChild(cell);
    expect(await read(edit)).toEqual({ layout, reports: [expect.stringContaining('missing ' + a)], errors: [] });
  });

  it('still compares an edited label when the automatic route times out', async () => {
    const edit = await editor();
    edit.cell('supply').setAttribute('target', a);
    edit.geometry('supply').setAttribute('x', '0.75');
    edit.setText('supply', 'new');
    const r = await importDrawio(input, edit.text(), { fallbackTimeoutMs: 1 });
    valid(input, r.layout);
    expect(r.errors.join()).toMatch(/fallback-timeout.*supply/);
    expect(r.reports).toContainEqual(expect.stringMatching(/^label supply:/));
  });

  it('swaps repeated occurrences, keeping the gap, and reads a drop into the gap', async () => {
    const edit = await editor(), p = centre(edit.box(a)), q = centre(edit.box(b));
    edit.centreAt(a, ...q).centreAt(b, ...p);
    expect(await read(edit)).toEqual({ layout: layout.replace('jack - jack#2', 'jack#2 - jack'), reports: [], errors: [] });
    edit.centreAt(a, ...p).centreAt(b, p[0], (p[1] + q[1]) / 2);
    expect(await read(edit)).toEqual({ layout: layout.replace('jack - jack#2 spare', 'jack jack#2 - spare'), reports: [], errors: [] });
  });

  it('uses the bound frame after a reparent and reads a relative child with an offset', async () => {
    const edit = await editor(), box = edit.box('rack'), s = edit.box(spare);
    edit.cell(spare).setAttribute('parent', 'pg:sheet');
    edit.centreAt(spare, box.x + box.w / 2, box.y + box.h);
    const r = await read(edit);
    expect(line(r.layout, 'rack', 'ports')).toBe('E jack - jack#2 S spare W align feed');
    expect(r.reports).toContainEqual(expect.stringContaining('parent ' + spare));
    edit.cell(spare).setAttribute('parent', 'rack');
    const g = edit.geometry(spare), offset = edit.doc.createElement('mxPoint');
    g.setAttribute('relative', '1'); g.setAttribute('x', '0.5'); g.setAttribute('y', '1');
    offset.setAttribute('as', 'offset'); offset.setAttribute('x', String(-s.w / 2)); offset.setAttribute('y', String(-s.h / 2)); g.appendChild(offset);
    expect((await read(edit)).layout).toBe(r.layout);
  });

  it.each(['off', 'corner', 'overlap', 'along'])('reports a drop the slots cannot reproduce (%s)', async kind => {
    const edit = await editor(), frame = edit.box('rack');
    if (kind === 'off') edit.move(a, -10, 0);
    if (kind === 'corner') edit.centreAt(a, frame.x + frame.w, frame.y);
    if (kind === 'overlap') edit.centreAt(a, ...centre(edit.box(b)));
    if (kind === 'along') edit.move(a, 0, 4);
    expect((await read(edit)).reports).toContainEqual(expect.stringContaining('port ' + a + ':'));
  });

  it.each(['remove', 'replace', 'ambiguous'])('ignores a drag with an invalid owner (%s)', async kind => {
    const edit = await editor(), frame = edit.box('rack'), wrapper = edit.cell(spare).parentNode as Element;
    if (kind === 'remove') wrapper.removeAttribute('pg-group');
    if (kind === 'replace') wrapper.setAttribute('pg-group', 'tray');
    if (kind === 'ambiguous') wrapper.setAttribute('pg-node', 'fan');
    edit.centreAt(spare, frame.x + frame.w / 2, frame.y);
    const r = await read(edit);
    expect(r.layout).toBe(layout);
    expect(r.reports).toEqual([expect.stringContaining('data ' + spare + ': pg-')]);
  });

  it('reports a deletion, a copy and a renamed port independently', async () => {
    const edit = await editor(), first = edit.cell(a).parentNode!, copy = first.cloneNode(true) as Element;
    copy.setAttribute('id', 'copy');
    first.parentNode!.replaceChild(copy, first);
    edit.setText(b, 'other');
    const r = await read(edit);
    expect(r.layout).toBe(layout);
    for (const what of ['added copy', 'missing ' + a, 'text ' + b]) expect(r.reports).toContainEqual(expect.stringContaining(what + ':'));
  });

  it.each([a, 'fan', 'rack', ''])('reports a reconnection to "%s" and writes auto', async target => {
    const edit = await editor(), cell = edit.cell('supply');
    if (target) cell.setAttribute('target', target);
    else cell.removeAttribute('target');
    const r = await read(edit);
    expect(line(r.layout, 'supply')).toBe('auto');
    expect(r.errors).toEqual([]);
    await exportDrawio(input, r.layout);
    expect(r.reports).toContainEqual(expect.stringContaining('auto supply: the edge has other ends'));
  });

  it('reads a waypoint against the port box and keeps the inward P end', async () => {
    const edit = await editor(), p = centre(edit.box('pg:port:rack.feed#1')), q = centre(edit.box('pg:port:fan.feed#1'));
    edit.waypoints('branch', [[(p[0] + q[0]) / 2, p[1]]]);
    expect(await read(edit)).toEqual({ layout, reports: [], errors: [] });
  });

  it('reports a pin on the wrong face and a floating end by port name', async () => {
    const edit = (await editor()).style('branch', { exitX: 0 });
    const cell = edit.cell('supply');
    cell.setAttribute('style', cell.getAttribute('style')!.replace(/entry[XY]=[^;]+;/g, ''));
    const r = await read(edit);
    expect(r.reports).toContainEqual(expect.stringMatching(/^end supply: .*floating end.*rack\.feed#1/));
    expect(r.reports).toContainEqual(expect.stringMatching(/^end branch: .*inward end on rack\.feed#1/));
  });

  it.each([['fan', 'yard'], ['relay', 'tray']])('reports a move of %s into %s without changing membership', async (id, parent) => {
    const edit = await editor();
    edit.cell(id).setAttribute('parent', parent);
    const r = await read(edit);
    expect(r.reports).toContainEqual(expect.stringContaining('parent ' + id + ':'));
    expect(r.reports.join()).not.toMatch(/place .* (inside|outside) frame/);
  });

  it('moves a frame with its ports and reads the new edge of a resized frame', async () => {
    const edit = (await editor()).move('rack', 180, 0);
    const moved = await read(edit);
    expect(line(moved.layout, 'fan')).not.toBe('1 3');
    expect(line(moved.layout, 'rack', 'ports')).toBe('E jack - jack#2 spare W align feed');
    const wider = (await editor()).move('rack', -130, 0);
    wider.geometry('rack').setAttribute('width', String(wider.box('rack').w + 130));
    for (const id of [a, b, spare]) wider.move(id, 130, 0);
    const resized = await read(wider);
    expect(line(resized.layout, 'rack', 'groups')).toBe('1 2-3');
    expect(line(resized.layout, 'rack', 'ports')).toBe('E jack - jack#2 spare W align feed');
  });

  it('reports a frame resize beyond the last track that snaps back to the same rectangle', async () => {
    const edit = await editor();
    edit.geometry('rack').setAttribute('width', String(edit.box('rack').w + 180));
    for (const id of [a, b, spare]) edit.move(id, 180, 0);
    expect((await read(edit)).reports).toContainEqual(expect.stringContaining('frame rack:'));
  });

  it('reports a node dragged through the frame even if drawio left the parent alone', async () => {
    const edit = (await editor()).move('fan', 250, 0);
    expect((await read(edit)).reports).toContainEqual(expect.stringMatching(/^place fan: .*rack/));
  });
});

describe('import-drawio edits', () => {
  it('snaps a moved node to the grid', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    // c goes one column pitch to the right of d: a new column 3.
    const c = centre(edit.box('c')), d = centre(edit.box('d'));
    edit.centreAt('c', d[0] + (d[0] - c[0]), d[1]);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'c')).toBe('2 3');
    expect(line(result.layout, 'd')).toBe('2 2');
    expect(result.errors).toEqual([]);
  });

  it('keeps the span of a moved node and reports a snap of more than half a track', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    // sw (3 1-2) goes down by one row pitch: row 4, the same span.
    const c = edit.box('c'), a = edit.box('a');
    edit.move('sw', 0, c.y - a.y);
    const moved = await importDrawio(input, edit.text());
    expect(line(moved.layout, 'sw')).toBe('4 1-2');
    expect(moved.reports.filter(r => r.startsWith('snap'))).toEqual([]);
    // Right of the grid, the new columns have the pitch of one empty track and one channel: a drop between two of
    // them snaps far, and that is a report.
    const two = sheet('g: {}', '  x: {group: g}\n  y: {group: g}\n', '');
    const far: string[][] = [];
    for (let right = 100; right <= 400; right += 10) {
      const e = new Edit(await exportDrawio(two, 'layout: 1\nnodes: {x: 1 1, y: 1 2}\nlinks: {}\n'));
      const y0 = centre(e.box('y'));
      e.centreAt('y', y0[0] + right, y0[1]);
      const r = await importDrawio(two, e.text());
      valid(two, r.layout);
      far.push(r.reports.filter(x => x.startsWith('place y:')));
    }
    expect(far.some(r => r.length > 0)).toBe(true);
  });

  it('swaps a pair of nodes', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    const c = edit.box('c'), d = edit.box('d');
    edit.centreAt('c', ...centre(d)).centreAt('d', ...centre(c));
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'c')).toBe('2 2');
    expect(line(result.layout, 'd')).toBe('2 1');
    expect(result.errors).toEqual([]);
  });

  it('puts a moved node that hits another node in a new track', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    // c goes on top of d, a little to the right: a new column after column 2, and d stays.
    const d = edit.box('d');
    edit.centreAt('c', d.x + d.w * 0.8, d.y + d.h / 2);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'd')).toBe('2 2');
    expect(line(result.layout, 'c')).toBe('2 3');
  });

  it('keeps the order of two nodes that snap to the same cell', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    // c and d go right of the grid, d a little left of c: both are nearest to column 3.
    const c = centre(edit.box('c')), d = centre(edit.box('d')), pitch = d[0] - c[0];
    edit.centreAt('c', d[0] + pitch + 10, d[1]).centreAt('d', d[0] + pitch - 10, d[1]);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'd')).toBe('2 3');
    expect(line(result.layout, 'c')).toBe('2 4');
  });

  it('adds a column before the grid and renumbers the cells and the channels', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    // b~d goes N S through v2 (by waypoints). Then c goes left of column 1: a new column 1.
    const b = edit.box('b'), d = edit.box('d'), c = edit.box('c');
    const [h0, v2, h2] = [await channelAt(input, fixtureLayout(), edit, 'h0'), await channelAt(input, fixtureLayout(), edit, 'v2'), await channelAt(input, fixtureLayout(), edit, 'h2')];
    edit.style('b~d', { exitX: 0.5, exitY: 0, entryX: 0.5, entryY: 1, edgeStyle: 'orthogonalEdgeStyle' })
      .waypoints('b~d', [[centre(b)[0], h0], [v2, h0], [v2, h2], [centre(d)[0], h2]]);
    edit.centreAt('c', centre(c)[0] - (centre(d)[0] - centre(c)[0]), centre(c)[1]);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'c')).toBe('2 1');
    expect(line(result.layout, 'a')).toBe('1 2');
    expect(line(result.layout, 'sw')).toBe('3 2-3');
    expect(line(result.layout, 'b~d')).toBe('N S v3');
  });

  it('steps back to auto when the old route of a link does not fit the moved node, and reports it', async () => {
    const input = sheet('g: {}', '  x: {group: g}\n  y: {group: g}\n', '  - [x, y]\n');
    const edit = new Edit(await exportDrawio(input, 'layout: 1\nnodes: {x: 1 1, y: 2 1}\nlinks: {x~y: S N}\n'));
    // y goes above x: x~y (S N) now goes up, so its sides do not fit.
    const x = centre(edit.box('x')), y = centre(edit.box('y'));
    edit.centreAt('y', x[0], x[1] - (y[1] - x[1]));
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'y')).toBe('1 1');
    expect(line(result.layout, 'x')).toBe('2 1');
    expect(line(result.layout, 'x~y')).toBe('auto');
    expect(result.reports.some(r => r.startsWith('auto x~y:'))).toBe(true);
    valid(input, result.layout);
  });

  it('keeps a moved node at its cell when its new cell breaks the layout check, and reports it', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    // d (in lan) goes above row 1: the frame of lan would hold a and b.
    const b = edit.box('b'), c = edit.box('c');
    edit.centreAt('d', centre(b)[0], centre(b)[1] - (centre(c)[1] - centre(b)[1]));
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'd')).toBe('2 2');
    expect(result.reports.some(r => r.startsWith('revert d:'))).toBe(true);
    valid(input, result.layout);
  });

  it('reads a changed link side as a straight line: direct', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    edit.style('a~c', { exitX: 1, exitY: 0.5, edgeStyle: 'none' }).waypoints('a~c', []);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'a~c')).toBe('E N direct');
  });

  it('maps waypoints to channels', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    // a~c leaves a on E, goes down the channel v1 between columns 1 and 2, and enters c on E.
    const a = edit.box('a'), c = edit.box('c'), v1 = await channelAt(input, fixtureLayout(), edit, 'v1');
    edit.style('a~c', { exitX: 1, exitY: 0.5, entryX: 1, entryY: 0.5, edgeStyle: 'orthogonalEdgeStyle' })
      .waypoints('a~c', [[v1, centre(a)[1]], [v1, centre(c)[1]]]);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'a~c')).toBe('E E');
    expect(result.reports).toEqual([]);
  });

  it('maps waypoints through a far channel to a via', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    // b~d leaves b on N into h0, goes right to v2, down v2 to h2 below row 2, and enters d on S: via v2.
    const b = edit.box('b'), d = edit.box('d');
    const [h0, v2, h2] = [await channelAt(input, fixtureLayout(), edit, 'h0'), await channelAt(input, fixtureLayout(), edit, 'v2'), await channelAt(input, fixtureLayout(), edit, 'h2')];
    edit.style('b~d', { exitX: 0.5, exitY: 0, entryX: 0.5, entryY: 1, edgeStyle: 'orthogonalEdgeStyle' })
      .waypoints('b~d', [[centre(b)[0], h0], [v2, h0], [v2, h2], [centre(d)[0], h2]]);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'b~d')).toBe('N S v2');
  });

  it('reads the waypoints of an edge that drawio moved into a group', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    // sw.p2~d goes up from p2 into h2 and to d. drawio keeps the edge in lan: the points are relative to lan.
    const p2 = edit.box('pg:port:sw.p2#1'), d = edit.box('d'), lan = edit.box('lan'), h2 = await channelAt(input, fixtureLayout(), edit, 'h2');
    edit.cell('sw.p2~d').setAttribute('parent', 'lan');
    edit.style('sw.p2~d', { edgeStyle: 'orthogonalEdgeStyle' })
      .waypoints('sw.p2~d', [[centre(p2)[0] - lan.x, h2 - lan.y], [centre(d)[0] - lan.x, h2 - lan.y]]);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'sw.p2~d')).toBe('P S');
    expect(result.reports).toEqual([]);
  });

  it('falls back to auto when the waypoints fit no channel, and reports it', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    const a = edit.box('a'), c = edit.box('c');
    edit.style('a~c', { edgeStyle: 'orthogonalEdgeStyle' }).waypoints('a~c', [[a.x + 3, a.y + a.h + 5], [c.x + c.w - 2, c.y - 7], [c.x - 1, c.y + 3]]);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'a~c')).toBe('auto');
    expect(result.reports.some(r => r.startsWith('auto a~c:'))).toBe(true);
  });

  it('reads the side and the order of the ports', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    const p1 = edit.geometry('pg:port:sw.p1#1'), p2 = edit.geometry('pg:port:sw.p2#1');
    const x1 = p1.getAttribute('x')!, x2 = p2.getAttribute('x')!;
    p1.setAttribute('x', x2); p2.setAttribute('x', x1);
    const swapped = await importDrawio(input, edit.text());
    expect(line(swapped.layout, 'sw', 'ports')).toBe('N p2 p1 - p3');
    // p3 goes to the S side: N has two ports now, so the gap goes.
    const sw = edit.box('sw'), p3 = edit.geometry('pg:port:sw.p3#1');
    p3.setAttribute('y', String(sw.h - Number(p3.getAttribute('height')) / 2));
    const moved = await importDrawio(input, edit.text());
    expect(line(moved.layout, 'sw', 'ports')).toBe('N p2 p1 S p3');
  });

  it('reads a changed group title anchor', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    edit.style('g', { align: 'right', verticalAlign: 'bottom' });
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'g')).toBe('bottom right');
  });

  it('reads a compressed diagram', async () => {
    const input = fixtureInput(), xml = await exportDrawio(input, fixtureLayout());
    const model = /<mxGraphModel[\s\S]*<\/mxGraphModel>/.exec(xml)![0];
    const packed = deflateRawSync(Buffer.from(encodeURIComponent(model))).toString('base64');
    const compressed = xml.replace(model, packed);
    const result = await importDrawio(input, compressed);
    expect(result.layout).toBe(stringifyLayout(checkLayoutText(input, fixtureLayout()).resolved!));
  });

  it('refuses a drawio file without a portograf layout', async () => {
    const input = fixtureInput();
    await expect(importDrawio(input, '<mxfile><diagram><mxGraphModel><root><mxCell id="0"/></root></mxGraphModel></diagram></mxfile>'))
      .rejects.toThrow(/no portograf layout/);
  });
});

describe('import-drawio CLI', () => {
  const dirs: string[] = [];
  afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))); });
  const run = (args: string[]) => spawnSync(process.execPath, ['bin/portograph.mjs', ...args], { encoding: 'utf8' });
  it('writes the layout file and lists the command in the help', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'portograf-import-')); dirs.push(dir);
    const drawio = join(dir, 'sheet.drawio'), out = join(dir, 'out.layout.yaml');
    expect(run(['render', `${FIXTURE}/input.yaml`, '--layout', `${FIXTURE}/layout.yaml`, '-o', drawio]).status).toBe(0);
    const result = run(['import-drawio', `${FIXTURE}/input.yaml`, drawio, '-o', out]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(await readFile(out, 'utf8')).toBe(stringifyLayout(checkLayoutText(fixtureInput(), fixtureLayout()).resolved!));
    expect(run(['--help']).stdout).toContain('portograph import-drawio <input.yaml> <edited.drawio> -o <layout.yaml>');
    expect(run(['import-drawio', `${FIXTURE}/input.yaml`]).status).toBe(1);
  });
});

describe('review 13: an owner edit is never lost in silence', () => {
  it('1: one waypoint outside all channels gives auto and a report', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    edit.waypoints('a~c', [[500, 500]]);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'a~c')).toBe('auto');
    expect(result.reports.some(r => r.startsWith('auto a~c:'))).toBe(true);
    valid(input, result.layout);
  });

  it('2: a node dropped between two rows gets a new row', async () => {
    const input = sheet('g: {}, lan: {}', '  a: {group: g}\n  b: {group: lan}\n  c: {group: lan}\n', '');
    const layout = 'layout: 1\nnodes: {a: 1 1, b: 2 1, c: 2 2}\nlinks: {}\n';
    const edit = new Edit(await exportDrawio(input, layout));
    const a = centre(edit.box('a')), b = centre(edit.box('b'));
    edit.centreAt('c', centre(edit.box('c'))[0], (a[1] + b[1]) / 2);
    const result = await importDrawio(input, edit.text());
    expect([line(result.layout, 'a'), line(result.layout, 'c'), line(result.layout, 'b')]).toEqual(['1 1', '2 2', '3 1']);
    valid(input, result.layout);
  });

  it('2: several nodes dropped on one node keep the order of their centres', async () => {
    const input = sheet('g: {}', ['a', 'b', 'c', 'd'].map(n => `  ${n}: {group: g}\n`).join(''), '');
    const edit = new Edit(await exportDrawio(input, 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 1 3, d: 1 4}\nlinks: {}\n'));
    const d = centre(edit.box('d'));
    edit.centreAt('a', d[0] + 5, d[1]).centreAt('b', d[0] + 10, d[1]).centreAt('c', d[0] + 15, d[1]);
    const result = await importDrawio(input, edit.text());
    const col = (n: string) => Number(line(result.layout, n)!.split(' ')[1]);
    expect(col('d') < col('a') && col('a') < col('b') && col('b') < col('c')).toBe(true);
    valid(input, result.layout);
  });

  it('3: a resize that the format gives exactly keeps the node in place', async () => {
    const input = sheet('g: {}', '  a: {group: g}\n  b: {group: g}\n  c: {group: g}\n', '');
    const filled = 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 2 1-2 fill}\nlinks: {}\n';
    const control = new Edit(await exportDrawio(input, 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 2 1-2}\nlinks: {}\n')).box('c');
    const edit = new Edit(await exportDrawio(input, filled));
    const c = edit.box('c'), g = edit.geometry('c');
    g.setAttribute('width', String(control.w));
    g.setAttribute('x', String(Number(g.getAttribute('x')) + (c.w - control.w) / 2));
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'c')).toBe('2 1-2');
    expect(result.reports).toEqual([]);
  });

  it('3: a resize that the format cannot give is reported', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    edit.geometry('sw').setAttribute('height', '210');
    const result = await importDrawio(input, edit.text());
    expect(result.reports.some(r => r.startsWith('size sw:'))).toBe(true);
    valid(input, result.layout);
  });

  it('4: a moved pill on a node that did not move gives a valid layout', async () => {
    const input = sheet('g: {}', '  a: {group: g, ports: [p]}\n  b: {group: g}\n', '  - [a.p, b]\n');
    const edit = new Edit(await exportDrawio(input, 'layout: 1\nnodes: {a: 1 1, b: 3 1}\nports: {a: E p}\nlinks: {a.p~b: P N}\n'));
    const a = edit.box('a'), pill = edit.geometry('pg:port:a.p#1');
    pill.setAttribute('x', String(a.w / 2 - Number(pill.getAttribute('width')) / 2));
    pill.setAttribute('y', String(-Number(pill.getAttribute('height')) / 2));
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'a', 'ports')).toBe('N p');
    expect(result.errors).toEqual([]);
    expect(result.reports.some(r => r.startsWith('auto a.p~b:'))).toBe(true);
    valid(input, result.layout);
  });

  it('5: a dragged group title gets the anchor at that place, or a report', async () => {
    const input = fixtureInput();
    const offset = (edit: Edit, x: number, y: number) => {
      const p = edit.doc.createElement('mxPoint'); p.setAttribute('x', String(x)); p.setAttribute('y', String(y)); p.setAttribute('as', 'offset');
      edit.geometry('g').appendChild(p);
    };
    const free = new Edit(await exportDrawio(input, fixtureLayout()));
    offset(free, 120, 65);
    const result = await importDrawio(input, free.text());
    expect(result.reports.some(r => r.startsWith('title g:'))).toBe(true);
    // The drag to the place of the bottom right title gives that anchor.
    const at = async (text: string) => (await routeLayout(input, checkLayoutText(input, text).resolved!)).geometry.groups.find(g => g.id === 'g')!.label.box;
    const [from, to] = [await at(fixtureLayout()), await at(fixtureLayout() + 'groups:\n  g: bottom right\n')];
    const exact = new Edit(await exportDrawio(input, fixtureLayout()));
    offset(exact, to.x - from.x, to.y - from.y);
    const moved = await importDrawio(input, exact.text());
    expect(line(moved.layout, 'g', 'groups')).toBe('bottom right');
    expect(moved.reports).toEqual([]);
  });

  it('6: a pill with relative geometry is on the side where drawio draws it', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    const g = edit.geometry('pg:port:sw.p3#1'), w = Number(g.getAttribute('width')), h = Number(g.getAttribute('height'));
    g.setAttribute('relative', '1'); g.setAttribute('x', '0.5'); g.setAttribute('y', '1');
    const p = edit.doc.createElement('mxPoint'); p.setAttribute('x', String(-w / 2)); p.setAttribute('y', String(-h / 2)); p.setAttribute('as', 'offset');
    g.appendChild(p);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'sw', 'ports')).toBe('N p1 p2 S p3');
    valid(input, result.layout);
  });

  it('7: one node move with many broken links repairs all of them', async () => {
    const leaves = Array.from({ length: 12 }, (_, i) => `l${i + 1}`);
    const input = sheet('g: {}', ['  root: {group: g}\n', ...leaves.map(l => `  ${l}: {group: g}\n`)].join(''), leaves.map(l => `  - [root, ${l}]\n`).join(''));
    const layout = `layout: 1\nnodes:\n  root: 1 1-12 fill\n${leaves.map((l, i) => `  ${l}: 2 ${i + 1}\n`).join('')}links:\n${leaves.map(l => `  root~${l}: S N\n`).join('')}`;
    const edit = new Edit(await exportDrawio(input, layout));
    edit.move('root', 0, 300);
    const result = await importDrawio(input, edit.text());
    expect(result.errors).toEqual([]);
    valid(input, result.layout);
  });

  it('8: an edge that drawio moved into a group with the same line keeps its route', async () => {
    const input = fixtureInput(), layout = fixtureLayout().replace('a~b: E W', 'a~b: auto');
    const edit = new Edit(await exportDrawio(input, layout));
    const g = edit.box('g'), points = Array.from(edit.geometry('a~b').getElementsByTagName('mxPoint')).filter(p => !p.getAttribute('as'))
      .map(p => [Number(p.getAttribute('x')) - g.x, Number(p.getAttribute('y')) - g.y] as [number, number]);
    edit.cell('a~b').setAttribute('parent', 'g');
    edit.waypoints('a~b', points);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'a~b')).toBe('auto');
    expect(result.reports).toEqual([]);
  });

  it('9: a deleted pill keeps the order of the other ports and is reported', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    const pill = edit.cell('pg:port:sw.p2#1');
    pill.parentNode!.removeChild(pill);
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'sw', 'ports')).toBe('N p1 p2 - p3');
    expect(result.reports.some(r => r.startsWith('missing pg:port:sw.p2#1'))).toBe(true);
  });

  it('reports the edits that the layout file cannot hold: text, style, a link label, a decoration, a new cell', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    edit.setText('a', 'Other');
    edit.style('b', { fillColor: '#ff0000' });
    edit.geometry('a~b').setAttribute('y', '20');
    edit.move('pg:legend:link::swatch', 10, 0);
    const note = edit.doc.createElement('mxCell');
    note.setAttribute('id', 'note'); note.setAttribute('vertex', '1'); note.setAttribute('parent', 'pg:sheet');
    edit.doc.getElementsByTagName('root')[0]!.appendChild(note);
    const result = await importDrawio(input, edit.text());
    expect(result.layout).toBe(stringifyLayout(checkLayoutText(input, fixtureLayout()).resolved!));
    for (const start of ['text a:', 'style b: fillColor', 'label a~b:', 'moved pg:legend:link::swatch:', 'added note:']) expect(result.reports.some(r => r.startsWith(start)), start).toBe(true);
  });

  it('12: the layout comes from the root cell, not from an owner cell', async () => {
    const input = fixtureInput();
    const xml = (await exportDrawio(input, fixtureLayout())).replace('<root>', '<root><UserObject id="note" label="n" pg-layout="annotation"><mxCell vertex="1" parent="pg:sheet"><mxGeometry x="0" y="0" width="10" height="10" as="geometry"/></mxCell></UserObject>');
    const result = await importDrawio(input, xml);
    expect(result.layout).toBe(stringifyLayout(checkLayoutText(input, fixtureLayout()).resolved!));
  });
});

describe('review 13: CLI', () => {
  const dirs: string[] = [];
  afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))); });
  const run = (args: string[]) => spawnSync(process.execPath, ['bin/portograph.mjs', ...args], { encoding: 'utf8' });
  it('exits 1 on a report, and 0 with --accept-reports; the file passes check-layout in both cases', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'portograf-import-')); dirs.push(dir);
    const drawio = join(dir, 'sheet.drawio'), edited = join(dir, 'edited.drawio'), out = join(dir, 'out.layout.yaml');
    expect(run(['render', `${FIXTURE}/input.yaml`, '--layout', `${FIXTURE}/layout.yaml`, '-o', drawio]).status).toBe(0);
    const edit = new Edit(await readFile(drawio, 'utf8'));
    edit.waypoints('a~c', [[500, 500]]);
    await writeFile(edited, edit.text());
    const refused = run(['import-drawio', `${FIXTURE}/input.yaml`, edited, '-o', out]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('report auto a~c:');
    expect(run(['check-layout', `${FIXTURE}/input.yaml`, '--layout', out]).status).toBe(0);
    expect(run(['import-drawio', `${FIXTURE}/input.yaml`, edited, '-o', out, '--accept-reports']).status).toBe(0);
  });

  it('13: a preview with a router error carries no layout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'portograf-import-')); dirs.push(dir);
    const input = join(dir, 'input.yaml'), layout = join(dir, 'layout.yaml'), out = join(dir, 'out.drawio');
    await writeFile(input, `portograf: 1\ngroups: {g: {}}\nnodes:\n  A: {group: g, ports: [p1, p2]}\n  B: {group: g, ports: [q1, q2]}\nlinks:\n  - [A.p1, B.q1, {id: s1}]\n  - [A.p2, B.q2, {id: s2}]\n  - [A.p1, B.q2, {id: l1}]\n  - [A.p2, B.q1, {id: l2}]\n`);
    await writeFile(layout, 'layout: 1\nnodes: {A: 1 1, B: 2 1}\nports: {A: S p1 p2, B: N q1 q2}\nlinks: {s1: P P, s2: P P, l1: P P, l2: P P}\n');
    const result = run(['render', input, '--layout', layout, '-o', out, '--preview']);
    expect(result.status).toBe(1);
    expect(await readFile(out, 'utf8')).not.toContain('pg-layout');
  });
});

describe('owner GUI test 1: frame resize by the handles', () => {
  it('owner-drag-1: a left-edge resize does not move the members; a frame that no rectangle gives is a frame report', async () => {
    const input = parseInput(readFileSync('testset/campus-avd/input.yaml', 'utf8'));
    const result = await importDrawio(input, readFileSync(`${FIXTURE}/owner-drag-1.drawio`, 'utf8'));
    expect(result.layout).toBe(stringifyLayout(checkLayoutText(input, readFileSync('layouts/campus-avd/astra-1.layout.yaml', 'utf8')).resolved!));
    expect(line(result.layout, 'SITE1_LEAF2A')).toBe('2 11-18 fill');
    // Each frame edge stops 75 px into a 124 px column: more than half a track from each boundary.
    expect(result.reports.map(r => r.split(':')[0])).toEqual(['frame wan', 'frame idf2']);
    expect(result.errors).toEqual([]);
    valid(input, result.layout);
  });

  it('still reports an actual edit to an older icon tile', async () => {
    const input = parseInput(readFileSync('testset/campus-avd/input.yaml', 'utf8'));
    const xml = readFileSync(`${FIXTURE}/owner-drag-1.drawio`, 'utf8');
    const changed = xml.replace('M12%202L2%207l10', 'M11%202L2%207l10');
    expect(changed).not.toEqual(xml);
    const result = await importDrawio(input, changed);
    expect(result.reports.filter(r => r.startsWith('style pg:icon:'))).toHaveLength(1);
  });

  const two = () => sheet('g: {}, h: {}', '  a: {group: g}\n  b: {group: h}\n', '');
  const layout = 'layout: 1\nnodes: {a: 1 1, b: 1 3}\nlinks: {}\n';
  /** Move one edge of a frame to the middle of a channel, as a drag of its handle; the children keep their relative place. */
  async function resize(edge: 'right' | 'left', group: string, channel: string) {
    const input = two(), edit = new Edit(await exportDrawio(input, layout));
    const at = await channelAt(input, layout, edit, channel), box = edit.box(group), g = edit.geometry(group);
    if (edge === 'right') g.setAttribute('width', String(at - box.x));
    else { g.setAttribute('x', String(Number(g.getAttribute('x')) + at - box.x)); g.setAttribute('width', String(box.x + box.w - at)); }
    return { input, result: await importDrawio(input, edit.text()) };
  }

  it('a right-edge resize that ends at a channel gives an explicit rectangle, without a report', async () => {
    const { input, result } = await resize('right', 'g', 'v2');
    expect(line(result.layout, 'g', 'groups')).toBe('1 1-2');
    expect(line(result.layout, 'a')).toBe('1 1');
    expect(result.reports).toEqual([]);
    valid(input, result.layout);
  });

  it('a left-edge resize gives an explicit rectangle and keeps the member in its cell', async () => {
    const { input, result } = await resize('left', 'h', 'v1');
    expect(line(result.layout, 'h', 'groups')).toBe('1 2-3');
    expect(line(result.layout, 'b')).toBe('1 3');
    expect(result.reports).toEqual([]);
    valid(input, result.layout);
  });

  it('a resize into a cell of another group keeps the carried frame, and is a report', async () => {
    const { input, result } = await resize('right', 'g', 'v3');
    expect(line(result.layout, 'g', 'groups')).toBeUndefined();
    expect(result.reports.some(r => r.startsWith('revert g:'))).toBe(true);
    valid(input, result.layout);
  });
});

describe('review 14: the final comparison reports each edit that the layout file does not give', () => {
  const names = (r: { reports: string[] }, id: string) => r.reports.some(x => x.includes(` ${id}: `));

  it('1: a waypoint that makes the line double back is a report', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    edit.waypoints('a~c', [[centre(edit.box('a'))[0], 500]]);
    const result = await importDrawio(input, edit.text());
    expect(names(result, 'a~c')).toBe(true);
    valid(input, result.layout);
  });

  it('2: nodes that share a snap track outside the grid keep the order of their centres', async () => {
    const input = sheet('g: {}', ['a', 'b', 'c', 'd'].map(n => `  ${n}: {group: g}\n`).join(''), '');
    const edit = new Edit(await exportDrawio(input, 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 1 3, d: 1 4}\nlinks: {}\n'));
    const d = centre(edit.box('d'));
    edit.centreAt('a', d[0] + 150, d[1]).centreAt('b', d[0] + 142, d[1]).centreAt('c', d[0] + 136, d[1]);
    const result = await importDrawio(input, edit.text());
    const col = (n: string) => Number(line(result.layout, n)!.split(' ')[1]);
    expect(col('d') < col('c') && col('c') < col('b') && col('b') < col('a')).toBe(true);
    valid(input, result.layout);
  });

  it('4: a step back that drops a via channel is a report', async () => {
    const input = sheet('g: {}', '  a: {group: g, ports: [p]}\n  b: {group: g}\n', '  - [a.p, b]\n');
    const layout = 'layout: 1\nnodes: {a: 1 1, b: 3 3}\nports: {a: S p}\nlinks: {a.p~b: P W h2}\n';
    const edit = new Edit(await exportDrawio(input, layout));
    const a = edit.box('a'), pill = edit.geometry('pg:port:a.p#1');
    pill.setAttribute('y', String(-Number(pill.getAttribute('height')) / 2));
    void a;
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'a', 'ports')).toBe('N p');
    expect(names(result, 'a.p~b')).toBe(true);
    valid(input, result.layout);
  });

  it('8: an exit offset that moves the end off the side is a report', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    edit.style('a~c', { exitDx: 40, exitDy: -20 });
    const result = await importDrawio(input, edit.text());
    expect(names(result, 'a~c')).toBe(true);
  });

  it('5: a title alignment with no anchor is a report', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    edit.style('g', { verticalAlign: 'middle' });
    const result = await importDrawio(input, edit.text());
    expect(result.reports.some(r => r.startsWith('title g:'))).toBe(true);
  });

  it('7: a frame edit that breaks a bus keeps the carried frame, writes a valid layout and is a report', async () => {
    const input = sheet('m: {}', '  x1: {group: m}\n  x4: {group: m}\n  x7: {group: m}\n', '  - [x1, x4, {class: sync}]\n  - [x1, x7, {class: sync}]\n  - [x4, x7, {class: sync}]\n');
    const layout = 'layout: 1\nnodes: {x1: 1 1, x4: 1 4, x7: 1 7}\ngroups: {m: 1-3 1-7}\nbuses: {mesh: h3 S class sync @0.25}\nlinks: {}\n';
    const edit = new Edit(await exportDrawio(input, layout));
    edit.geometry('m').setAttribute('height', '100');
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'm', 'groups')).toBe('1-3 1-7');
    expect(result.reports.some(r => r.startsWith('revert m:'))).toBe(true);
    valid(input, result.layout);
  });

  it('an export without the legend imports with no report; a deleted legend cell is a report', async () => {
    const input = fixtureInput();
    expect((await importDrawio(input, await exportDrawio(input, fixtureLayout(), false))).reports).toEqual([]);
    const edit = new Edit(await exportDrawio(input, fixtureLayout()));
    const cell = edit.cell('pg:legend:link::label');
    cell.parentNode!.removeChild(cell);
    expect(names(await importDrawio(input, edit.text()), 'pg:legend:link::label')).toBe(true);
  });

  it('the result of an unchanged round trip draws each legend cell at its place', async () => {
    const input = parseInput(readFileSync('testset/ntp/input.yaml', 'utf8'));
    const text = readFileSync('layouts/ntp/opus-3.layout.yaml', 'utf8');
    const before = new Edit(await exportDrawio(input, text));
    const result = await importDrawio(input, before.text());
    const after = new Edit(await exportDrawio(input, result.layout));
    const ids = Array.from(before.doc.getElementsByTagName('mxCell')).map(c => c.getAttribute('id')).filter((id): id is string => !!id && id.startsWith('pg:legend:'));
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(after.box(id), id).toEqual(before.box(id));
  });

  it('a moved bus tap end and two swapped legend boxes are reports', async () => {
    const input = parseInput(readFileSync('testset/ntp/input.yaml', 'utf8'));
    const edit = new Edit(await exportDrawio(input, readFileSync('layouts/ntp/opus-3.layout.yaml', 'utf8')));
    const target = Array.from(edit.geometry('pg:bus:sync:tap:loc1ntp001').getElementsByTagName('mxPoint')).find(p => p.getAttribute('as') === 'targetPoint')!;
    target.setAttribute('x', String(Number(target.getAttribute('x')) + 150));
    const result = await importDrawio(input, edit.text());
    expect(names(result, 'pg:bus:sync:tap:loc1ntp001')).toBe(true);

    const small = fixtureInput(), swap = new Edit(await exportDrawio(small, fixtureLayout()));
    const [n, l] = [swap.geometry('pg:legend:node::label'), swap.geometry('pg:legend:link::label')];
    for (const k of ['x', 'y', 'width', 'height']) { const v = n.getAttribute(k)!; n.setAttribute(k, l.getAttribute(k)!); l.setAttribute(k, v); }
    const swapped = await importDrawio(small, swap.text());
    expect(names(swapped, 'pg:legend:node::label') && names(swapped, 'pg:legend:link::label')).toBe(true);
  });

  it('a deleted group and a changed text alignment of a node are reports', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    for (const id of ['a', 'b']) {
      const box = edit.box(id), g = edit.geometry(id);
      edit.cell(id).setAttribute('parent', 'pg:sheet');
      g.setAttribute('x', String(box.x)); g.setAttribute('y', String(box.y));
    }
    const group = edit.cell('g');
    group.parentNode!.removeChild(group);
    const result = await importDrawio(input, edit.text());
    expect(names(result, 'g') && names(result, 'a') && names(result, 'b')).toBe(true);
    const align = new Edit(await exportDrawio(input, fixtureLayout()));
    align.style('a', { align: 'right' });
    expect((await importDrawio(input, align.text())).reports.some(r => r.startsWith('style a:'))).toBe(true);
  });
});

describe('review 15: the last fix round of the import', () => {


  it('owner-drag-2: a port swap whose pills drawio moved into the group compares against the declared node', async () => {
    const input = fixtureInput();
    const result = await importDrawio(input, readFileSync(`${FIXTURE}/owner-drag-2.drawio`, 'utf8'));
    expect(line(result.layout, 'sw', 'ports')).toBe('N p1 p3 - p2');
    expect(line(result.layout, 'sw.p2~d')).toBe('auto');
    expect(result.reports.map(r => r.slice(0, r.indexOf(': ')))).toEqual(['auto sw.p2~d', 'parent pg:port:sw.p2#1', 'parent pg:port:sw.p3#1']);
    expect(result.errors).toEqual([]);
    valid(input, result.layout);
  });

  it('a waypoint that takes the line into its end node and back is a path report', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    edit.waypoints('a~c', [[82, 205]]);
    const result = await importDrawio(input, edit.text());
    expect(result.reports.filter(r => r.startsWith('path a~c:'))).toHaveLength(1);
    valid(input, result.layout);
  });

  it('an elbow edge style on a straight direct link is a path report', async () => {
    const input = sheet('g: {}', '  a: {group: g}\n  b: {group: g}\n', '  - [a, b]\n');
    const edit = new Edit(await exportDrawio(input, 'layout: 1\nnodes: {a: 1 1, b: 2 2}\nlinks: {a~b: E W direct}\n'));
    edit.style('a~b', { edgeStyle: 'elbowEdgeStyle' });
    const result = await importDrawio(input, edit.text());
    expect(result.reports.filter(r => r.startsWith('path a~b:'))).toHaveLength(1);
    valid(input, result.layout);
  });

  it('an unchanged elbow style stays quiet: a waypoint on a channel of a square line is no path report', async () => {
    const input = fixtureInput(), edit = new Edit(await exportDrawio(input, fixtureLayout()));
    edit.style('a~b', { edgeStyle: 'orthogonalEdgeStyle' });
    const result = await importDrawio(input, edit.text());
    expect(result.reports).toEqual([]);
  });

  describe('node snap', () => {
    const input = sheet('g: {}', '  w: {group: g, label: "a very wide node with a long label that sets the width of column one"}\n  b: {group: g}\n  c: {group: g}\n', '');
    const layout = 'layout: 1\nnodes: {w: 1 1, b: 2 1, c: 2 2}\nlinks: {}\n';

    it('a small drag in the cell is quiet', async () => {
      const edit = new Edit(await exportDrawio(input, layout));
      edit.move('b', 2, 2);
      const result = await importDrawio(input, edit.text());
      expect(result.reports).toEqual([]);
      expect(line(result.layout, 'b')).toBe('2 1');
    });

    it('a drag in the cell that puts the box on another node is a place report', async () => {
      const edit = new Edit(await exportDrawio(input, layout));
      const col = edit.box('w'), c = edit.box('c'), b = edit.box('b');
      // The centre stays in column 1; the box goes 10 px into c.
      const x = c.x + 10 - b.w / 2;
      expect(x < col.x + col.w).toBe(true);
      edit.centreAt('b', x, centre(b)[1]);
      const result = await importDrawio(input, edit.text());
      expect(line(result.layout, 'b')).toBe('2 1');
      expect(result.reports.filter(r => r.startsWith('place b:'))).toHaveLength(1);
      valid(input, result.layout);
    });
  });

  describe('an older export without pg-legend', () => {
    const older = async (legend: boolean) => {
      const edit = new Edit(await exportDrawio(fixtureInput(), fixtureLayout(), legend));
      edit.doc.getElementsByTagName('UserObject')[0]!.removeAttribute('pg-legend');
      return edit;
    };
    it('imports with no report, with and without the legend', async () => {
      for (const legend of [true, false]) {
        const result = await importDrawio(fixtureInput(), (await older(legend)).text());
        expect(result.reports, String(legend)).toEqual([]);
        expect(result.layout).toBe(stringifyLayout(checkLayoutText(fixtureInput(), fixtureLayout()).resolved!));
      }
    });
    it('a deleted legend cell is not a report (the legend option is unknown)', async () => {
      const edit = await older(true), cell = edit.cell('pg:legend:link::label');
      cell.parentNode!.removeChild(cell);
      expect((await importDrawio(fixtureInput(), edit.text())).reports).toEqual([]);
    });
  });
});

describe('review 16: link edits whose drawn line the comparison does not know', () => {
  const input = () => sheet('g: {}', '  a: {group: g}\n  b: {group: g}\n', '  - [a, b]\n');
  const layout = 'layout: 1\nnodes: {a: 1 1, b: 2 2}\nlinks: {a~b: E W direct}\n';

  for (const name of ['sideToSideEdgeStyle', 'isometricEdgeStyle']) {
    it(`a changed connector style ${name} is a path report`, async () => {
      const edit = new Edit(await exportDrawio(input(), layout));
      edit.style('a~b', { edgeStyle: name });
      const result = await importDrawio(input(), edit.text());
      expect(result.reports).toEqual([`path a~b: connector style ${name} is not read; the layout draws the line of its route`]);
      valid(input(), result.layout);
    });
  }

  it('an end without its pin reads the side that faces the other end, and is an end report', async () => {
    const edit = new Edit(await exportDrawio(input(), layout));
    const cell = edit.cell('a~b');
    cell.setAttribute('style', (cell.getAttribute('style') ?? '').split(';').filter(kv => !/^(exit|entry)[XY]=/.test(kv)).join(';'));
    const result = await importDrawio(input(), edit.text());
    expect(line(result.layout, 'a~b')).toBe('S N direct');
    expect(result.reports.map(r => r.slice(0, r.indexOf(': ')))).toEqual(['end a~b', 'end a~b']);
    expect(result.reports[0]).toContain('floating end');
    valid(input(), result.layout);
  });
});

describe('independent edits on a hand-layout link', () => {
  const input = sheet('g: {}', '  a: {group: g, ports: [p]}\n  b: {group: g, ports: [q]}', '  - [a.p, b.q, {id: ab, label: Hi}]');
  const layout = 'layout: 1\nnodes: {a: 1 1, b: 1 2}\nports: {a: E p, b: W q}\nlinks: {ab: P P direct}\n';

  for (const [prefix, end, port] of [['exit', 'from', 'a.p#1'], ['entry', 'to', 'b.q#1']] as const) {
    it(`reports a floating ${end} end and keeps the declared port`, async () => {
      const edit = new Edit(await exportDrawio(input, layout));
      const cell = edit.cell('ab');
      cell.setAttribute('style', cell.getAttribute('style')!.replace(new RegExp(`${prefix}(X|Y|Perimeter)=[^;]*;`, 'g'), ''));
      const result = await importDrawio(input, edit.text());
      expect(result.reports).toHaveLength(1);
      expect(result.reports[0]).toContain(`end ab: the ${end} end`);
      expect(result.reports[0]).toContain('floating end');
      expect(result.reports[0]).toContain(port);
      expect(line(result.layout, 'ab')).toBe('P P direct');
      valid(input, result.layout);
    });
  }

  it('reports both changed text and an invalid waypoint once', async () => {
    const edit = new Edit(await exportDrawio(input, layout.replace(' direct', '')));
    expect(edit.textOf('ab')).toBe('Hi');
    edit.style('ab', { edgeStyle: 'none' });
    edit.setText('ab', 'Bye');
    edit.waypoints('ab', [[150, 106]]);
    const result = await importDrawio(input, edit.text());
    expect(result.reports.map(r => r.split(': ')[0])).toEqual(['auto ab', 'text ab']);
    expect(result.reports[1]).toContain('Bye');
    valid(input, result.layout);
  });

  it('keeps both floating end reports alongside a route fallback', async () => {
    const edit = new Edit(await exportDrawio(input, layout));
    const cell = edit.cell('ab');
    cell.setAttribute('style', cell.getAttribute('style')!.replace(/(exit|entry)(X|Y|Perimeter)=[^;]*;/g, ''));
    edit.waypoints('ab', [[150, 106], [180, 130]]).style('ab', { edgeStyle: 'none' });
    const result = await importDrawio(input, edit.text());
    expect(result.reports.map(r => r.split(': ')[0])).toEqual(['auto ab', 'end ab', 'end ab']);
    expect(result.reports[1]).toContain('a.p#1');
    expect(result.reports[2]).toContain('b.q#1');
    valid(input, result.layout);
  });

  it('reports a moved label independently of a reconnection', async () => {
    const edit = new Edit(await exportDrawio(input, layout.replace(' direct', '')));
    edit.cell('ab').setAttribute('target', 'a');
    edit.geometry('ab').setAttribute('y', '20');
    const result = await importDrawio(input, edit.text());
    expect(result.reports.map(r => r.split(': ')[0])).toEqual(['auto ab', 'label ab']);
    valid(input, result.layout);
  });
});

describe('issue 14: size words, edge words and inline links in the import', () => {
  const pair = () => sheet('g: {}', '  a: {group: g}\n  b: {group: g, label: "two\\nlines"}\n  c: {group: g}\n', '');

  it('a resize of a node in a size set keeps the word, and the comparison reports the size', async () => {
    const input = pair(), edit = new Edit(await exportDrawio(input, 'layout: 1\nnodes: {a: 1 1 height=b, b: 1 2, c: 1 3}\nlinks: {}\n'));
    const g = edit.geometry('a');
    g.setAttribute('height', String(Number(g.getAttribute('height')) + 30));
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'b')).toBe('1 2 height=a'); // canonical: the first node of the set has no word
    expect(result.reports.some(r => r.startsWith('size a:'))).toBe(true);
    valid(input, result.layout);
  });

  it('a resize that would give fill to a node of a size set keeps the carried node, with a report', async () => {
    const input = pair(), layout = 'layout: 1\nnodes: {a: 1-2 1 height=b, b: 1 2, c: 2 2}\nlinks: {}\n';
    const control = new Edit(await exportDrawio(input, 'layout: 1\nnodes: {a: 1-2 1 fill, b: 1 2, c: 2 2}\nlinks: {}\n')).box('a');
    const edit = new Edit(await exportDrawio(input, layout));
    const a = edit.box('a'), g = edit.geometry('a');
    g.setAttribute('height', String(control.h));
    g.setAttribute('y', String(Number(g.getAttribute('y')) + (a.h - control.h) / 2));
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'a')).toBe('1-2 1');
    expect(line(result.layout, 'b')).toBe('1 2 height=a');
    expect(result.reports.some(r => r.startsWith('revert a:'))).toBe(true);
    valid(input, result.layout);
  });

  it('a frame resize that puts an edge of an edge set in another channel keeps the carried frame, with a report', async () => {
    const input = sheet('core: {}, west: {}, hall: {parent: west}', '  c1: {group: core}\n  c2: {group: core}\n  h1: {group: hall}\n  h2: {group: west}\n', '');
    const layout = 'layout: 1\nnodes: {c1: 1 1, c2: 1 2, h1: 2 1, h2: 2 2}\ngroups:\n  core: W=west E=west\nlinks: {}\n';
    const edit = new Edit(await exportDrawio(input, layout));
    const at = await channelAt(input, layout, edit, 'v1'), box = edit.box('core');
    edit.geometry('core').setAttribute('width', String(at - box.x));
    const result = await importDrawio(input, edit.text());
    expect(line(result.layout, 'core', 'groups')).toBeUndefined();
    expect(line(result.layout, 'west', 'groups')).toBe('E=core W=core');
    expect(result.reports.some(r => r.startsWith('revert core:'))).toBe(true);
    valid(input, result.layout);
  });

  it('an inline link stays inline when its end node moves, and an elbow on it makes a channel route', async () => {
    const input = sheet('g: {}', '  f: {group: g}\n  r: {group: g}\n  x: {group: g}\n', '  - [f, r]\n  - [f, x]');
    const layout = 'layout: 1\nnodes: {f: 1 1-4 fill, r: 3 3-4 fill, x: 3 1}\nlinks: {f~r: S N inline, f~x: S N direct}\n';
    const plain = await importDrawio(input, await exportDrawio(input, layout));
    expect(plain.reports).toEqual([]);
    expect(line(plain.layout, 'f~r')).toBe('S N inline');
    const edit = new Edit(await exportDrawio(input, layout));
    const r = edit.box('r');
    edit.move('r', 0, (await channelAt(input, layout, edit, 'h3')) + r.h - r.y);
    const moved = await importDrawio(input, edit.text());
    expect(line(moved.layout, 'f~r')).toBe('S N inline');
    valid(input, moved.layout);
  });
});

describe('review 19: drawio edits keep or drop inline by the drawn line', () => {
  const input = () => sheet('g: {}', '  a: {group: g}\n  b: {group: g}\n', '  - [a, b]');
  const layout = 'layout: 1\nnodes: {a: 1 1, b: 3 1}\nlinks: {a~b: S N inline}\n';

  it('a waypoint on the straight line keeps inline', async () => {
    const doc = input(), edit = new Edit(await exportDrawio(doc, layout));
    const a = edit.box('a'), b = edit.box('b'), x = a.x + a.w / 2;
    edit.waypoints('a~b', [[x, (a.y + a.h + b.y) / 2]]);
    const result = await importDrawio(doc, edit.text());
    expect(line(result.layout, 'a~b')).toBe('S N inline');
    expect(result.reports).toEqual([]);
    valid(doc, result.layout);
  });

  it('an orthogonal connector style on the straight line keeps inline', async () => {
    const doc = input(), edit = new Edit(await exportDrawio(doc, layout));
    edit.style('a~b', { edgeStyle: 'orthogonalEdgeStyle' });
    const result = await importDrawio(doc, edit.text());
    expect(line(result.layout, 'a~b')).toBe('S N inline');
    valid(doc, result.layout);
  });

  it('both ends moved to the E sides give E E direct, not auto', async () => {
    const doc = input(), edit = new Edit(await exportDrawio(doc, layout));
    edit.style('a~b', { exitX: 1, exitY: 0.5, entryX: 1, entryY: 0.5 });
    const result = await importDrawio(doc, edit.text());
    expect(line(result.layout, 'a~b')).toBe('E E direct');
    expect(result.reports.filter(r => r.startsWith('auto'))).toEqual([]);
    valid(doc, result.layout);
  });
});

describe('import-drawio colours of a fixed theme', () => {
  it('reads light-dark(c,c) and a plain c as one colour, and still reports a changed colour', async () => {
    const input = fixtureInput(), text = fixtureLayout();
    const fresh = await exportDrawio(input, text);
    // The export pairs every colour; an older export wrote the plain value.
    expect(fresh).toMatch(/fillColor=light-dark\((#[0-9a-f]{6}),\1\)/);
    expect(fresh).not.toMatch(/Color=#/);
    const canonical = stringifyLayout(checkLayoutText(input, text).resolved!);
    for (const file of [fresh, fresh.replace(/light-dark\((#[0-9a-f]{6}),\1\)/g, '$1')]) {
      const result = await importDrawio(input, file);
      expect(result.errors).toEqual([]);
      expect(result.reports).toEqual([]);
      expect(result.layout).toBe(canonical);
    }
    const recoloured = await importDrawio(input, new Edit(fresh).style('a', { fillColor: 'light-dark(#ff0000,#ff0000)' }).text());
    expect(recoloured.reports.some(r => r.startsWith('style a: fillColor=light-dark(#ff0000,#ff0000)'))).toBe(true);
  });
});
