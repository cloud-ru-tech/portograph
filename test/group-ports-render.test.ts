import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLayoutText, checkPicture, computeGeometry, parseInput, placeLabels, renderDrawio, renderPng, renderSvg, routeLayout } from '../src/index.js';
import { framePlaces } from '../src/geometry/frame-slots.js';
import { ALIGN_TOLERANCE } from '../src/geometry/align.js';
import { checkTopology } from '../src/layout-file/ends.js';
import { handExportProblems } from '../scripts/sheet-check.mjs';

const fixture = (name: string) => readFileSync(`test/fixtures/group-ports/frame-${name}.yaml`, 'utf8');
const input = fixture('port-label-room'), layout = fixture('port-label-room.layout');
async function draw(source = input, text = layout) {
  const doc = parseInput(source);
  const check = checkLayoutText(doc, text);
  expect(check.errors).toEqual([]);
  const resolved = check.resolved!;
  const result = await routeLayout(doc, resolved);
  expect(result.errors).toEqual([]);
  return { doc, resolved, result, ...result, warnings: check.warnings };
}

describe('hand exports of named ports on a frame', () => {
  it.each(['', ' direct @0.3'])('leaves room for text on both faces%s', async mode => {
    const { doc, geometry, routes, warnings, resolved, result } = await draw(input, layout.replace('E P', 'E P' + mode).replace('P W', 'P W' + mode));
    expect(warnings).toEqual([]);
    expect(checkPicture(doc, resolved, result).defects).toEqual([]);
    const svg = renderSvg(doc, geometry, routes), xml = renderDrawio(doc, geometry, routes);
    expect(svg.indexOf('id="pg:port:core.a-long-uplink-name#1"')).toBeGreaterThan(svg.lastIndexOf('class="link-line"'));
    expect(svg).toMatch(/data-id="core.a-long-uplink-name"[^>]+data-owner="core"[^>]+data-side="W"[^>]+data-kind="named"[^>]+data-active="true"[^]*?font-size="18"/);
    expect(svg).toMatch(/data-id="core.spare"[^>]*data-active="false"[^]*?rotate\(-90 [^]*?font-size="11"/);
    expect(svg).toContain('data-class="uplink"');
    expect(xml).toContain('pg:legend:port:uplink:label');
    expect(xml).toContain('pg-group="core"');
    expect(xml).toContain('zone="green"');
    expect(xml).toContain('fontSize=18;');
    expect(xml).toContain('fontSize=11;');
    expect(renderPng(doc, geometry, routes).toString('ascii', 1, 4)).toBe('PNG');
    const problems = (s: string, x: string) => handExportProblems(doc, geometry, routes, s, x);
    expect(problems(svg, xml)).toEqual([]);
    expect(problems(svg.replace('data-owner="core"', 'data-owner="field"'), xml)).not.toEqual([]);
    expect(problems(svg, xml.replace('pg-side="left"', 'pg-side="right"'))).not.toEqual([]);
    expect(problems(svg, xml.replace('pg-group="core"', 'pg-node="core"'))).not.toEqual([]);
  });

  it.each(['fan-1-4', 'fan-3-3', 'nested-jog'])('clips every lead in %s and keeps owner and side', async name => {
    const { doc, geometry, routes } = await draw(fixture(name), fixture(name + '.layout'));
    const svg = renderSvg(doc, geometry, routes), xml = renderDrawio(doc, geometry, routes);
    expect(handExportProblems(doc, geometry, routes, svg, xml)).toEqual([]);
    expect(xml).not.toMatch(/exitX=0\.5;exitY=0\.5;/);
    expect(svg).not.toContain('M' + geometry.ports![0]!.at.join(' ') + ' L');
  });

  it('draws an inward end, an idle occurrence and a bare end without a dot on the frame', async () => {
    const { doc, geometry, routes, warnings } = await draw(
      'portograph: 3\ngroups: {core: {ports: [p, p]}}\nnodes: {sink: {group: core}}\nlinks: [[core.p#2, sink], [core, sink]]',
      'layout: 1\nnodes: {sink: 1 1}\nports: {core: W p#2 E p#1}\nlinks: {core.p#2~sink: P W, core~sink: E E}');
    expect(warnings).toEqual([]);
    expect(renderSvg(doc, geometry, routes).match(/class="link-end"/g)).toHaveLength(2);
    expect(renderDrawio(doc, geometry, routes)).toContain('pg-id="core:p#2"');
  });

  it('clips both ends of a loop at distinct places on one port of an empty group', async () => {
    const { doc, geometry, routes } = await draw(
      'portograph: 3\ngroups: {core: {ports: [loop]}}\nnodes: {}\nlinks: [[core.loop, core.loop]]',
      'layout: 1\nnodes: {}\ngroups: {core: 1 1}\nports: {core: W loop}\nlinks: {core.loop~core.loop: P P h1}');
    const xml = renderDrawio(doc, geometry, routes), svg = renderSvg(doc, geometry, routes);
    const [, first, last] = /exitX=1;exitY=([^;]+);.*entryX=1;entryY=([^;]+);/.exec(xml)!;
    expect([Number(first), Number(last)].sort()).toEqual([0.25, 0.75]);
    expect(handExportProblems(doc, geometry, routes, svg, xml)).toEqual([]);
  });

  it('resolves group and port turn fields separately and exports the group role', async () => {
    const { doc, geometry, routes } = await draw(input.replace('class: large', 'class: large\n    role: aggregation'));
    const pills = geometry.groups.find(g => g.id === 'core')!.portPills!;
    expect(pills['core.a-long-uplink-name#1']).toMatchObject({ turn: 'always' });
    expect(pills['core.spare#1']).toMatchObject({ turn: 'auto' });
    expect(renderSvg(doc, geometry, routes)).toContain('data-role="aggregation"');
  });

  it('keeps the node font fixed when a group port and node share a class', async () => {
    const { doc, geometry, routes, warnings } = await draw(input.replace('source: {group: field}', 'source: {group: field, ports: [out], class: large}').replace('from: source,', 'from: source.out,'),
      layout.replace('ports: {core:', 'ports: {source: E out, core:').replace('E P', 'P P'));
    expect(warnings.map(w => w.code)).toEqual(['size-not-applied']);
    const svg = renderSvg(doc, geometry, routes);
    expect(svg).toMatch(/id="pg:port:source.out#1"[^]*?<text [^>]+font-size="10"/);
    expect(svg).toMatch(/id="pg:port:core.a-long-uplink-name#1"[^]*?<text [^>]+font-size="18"/);
  });

  it('refuses undeclared, missing and forged group places even with cached labels', async () => {
    const { doc, geometry, routes, resolved } = await draw();
    const placed = placeLabels(doc, geometry, routes, { layout: resolved });
    const bare = parseInput(input.replace(/ {4}ports:[^]*?nodes:/, 'nodes:').replaceAll('core.a-long-uplink-name', 'core'));
    const other = await routeLayout(bare, checkLayoutText(bare, layout.replace(/^ports:.*$/m, '').replaceAll('P', 'W')).resolved!);
    for (const render of [renderSvg, renderPng, renderDrawio]) {
      const bad = expect.objectContaining({ code: 'layout-topology' });
      expect(() => render(bare, geometry, other.routes, { placed })).toThrow(bad);
      expect(() => render(bare, other.geometry, routes)).toThrow(bad);
      expect(() => render(doc, geometry, other.routes)).toThrow(bad);
      expect(() => render(doc, other.geometry, routes)).toThrow(bad);
      const forged = structuredClone(routes);
      forged.ports![0]!.group = 'field';
      expect(() => render(doc, geometry, forged, { placed })).toThrow(bad);
      forged.ports![0]!.group = 'core';
      forged.ports![0]!.side = 'E';
      expect(() => render(doc, geometry, forged)).toThrow(bad);
      const both = structuredClone(geometry);
      both.ports![1]!.side = 'N';
      const copied = { ...routes, ports: both.ports };
      expect(() => render(doc, both, copied)).toThrow(bad);
    }
  });

  it('checks a return through the attached box and a wrong visible exit after a hidden turn', async () => {
    const { doc, geometry, routes, result, resolved } = await draw();
    const wire = routes.links[1]!, [x, y] = wire.points[0]!, end = wire.points.at(-1)!;
    const depth = geometry.groups[1]!.portPills!['core.a-long-uplink-name#1']!.width / 2;
    wire.points = [[x,y], [x+depth+1,y], [x+depth+1,y+2], [x-1,y+2], end];
    expect(checkPicture(doc, resolved, result).defects).toContainEqual(expect.objectContaining({ code: 'label-collision', ids: ['core.a-long-uplink-name#1', 'branch'] }));
    for (const [lead, turn] of [[1, -depth-2], [depth, depth-2]] as const) {
      wire.points = [[x,y], [x+lead,y], [x+turn,y], end];
      expect(checkPicture(doc, resolved, result).defects).toContainEqual(expect.objectContaining({ code: 'route-attachment', ids: expect.arrayContaining(['branch']) }));
    }
  });

  it('checks the measured box against another frame, a node body, a title and an idle box', async () => {
    const { doc, geometry, routes, resolved } = await draw();
    const [x,y] = geometry.ports![0]!.at;
    geometry.groups[0]!.box.x = x-1;
    geometry.nodes[0]!.box.x = x-1;
    geometry.groups[1]!.label.box.x = x;
    geometry.groups[1]!.label.box.y = y;
    geometry.ports![1]!.at = [x,y];
    const { collisions } = placeLabels(doc, geometry, routes, { layout: resolved, partial: true });
    const hits = collisions.filter(c => c.ids.includes('core.a-long-uplink-name#1')).flatMap(c => c.ids);
    expect(hits).toEqual(expect.arrayContaining(['field', 'source', 'core', 'core.spare#1']));
  });
});

describe('hand layout review cases', () => {
  it('admits both limits of the frame fit tolerance', () => {
    const doc = parseInput(input), group = computeGeometry(doc, checkLayoutText(doc, layout).resolved!).groups[1]!;
    const { fits } = framePlaces({ id:'core', side:'W', count:1, pitch:20, range:{start:1,end:1}, title:0 }, group, [{index:1,start:0,size:60}], 0);
    expect([10-ALIGN_TOLERANCE, 50+ALIGN_TOLERANCE, 9, 51].map(fits)).toEqual([true,true,false,false]);
  });

  it('counts track space after an aligned slot up to the track edge', () => {
    const doc = parseInput('portograph: 3\ngroups: {out: {}, core: {ports: [p1, p2]}}\nnodes: {a: {group: out}, b: {group: out}, m: {group: core}, n: {group: core}}\nlinks: [[a, core.p1], [b, core.p2], [b, core]]');
    const text = 'layout: 1\nnodes: {a: 1 1, b: 2 1, m: 1 2, n: 2 2}\nports: {core: W align p1 - p2}\nlinks: {a~core.p1: E P, b~core.p2: E P, b~core: E W}';
    expect(computeGeometry(doc, checkLayoutText(doc, text).resolved!).portAlign?.[0]?.message).toContain('only 18 px after the last slot');
  });

  it('checks each identity independently of link count, slots and the other end', () => {
    const doc = parseInput(input), resolved = checkLayoutText(doc, layout).resolved!;
    const stale = expect.objectContaining({code:'layout-topology'});
    const edited = structuredClone(doc);
    edited.groups.core!.parent = 'field';
    expect(() => checkTopology(edited, resolved)).toThrow(stale);
    for (const edit of [
      (r: typeof resolved) => r.links.pop(),
      (r: typeof resolved) => { r.links[1] = r.links[0]!; },
      (r: typeof resolved) => { r.links[0]!.route!.to.owner.id = 'field'; },
      (r: typeof resolved) => { r.links[0]!.route!.to.side = 'E'; },
      (r: typeof resolved) => { r.ports!.push({group:'missing',side:'S',point:'gap',order:1}); },
    ]) {
      const r = structuredClone(resolved);
      edit(r);
      expect(() => checkTopology(doc, r)).toThrow(stale);
    }
    const bare = parseInput('portograph: 3\ngroups: {g: {}, h: {}}\nnodes: {a: {group: g}, b: {group: h}}\nlinks: [[g, b]]');
    const r = checkLayoutText(bare,'layout: 1\nnodes: {a: 1 1, b: 1 2}\nlinks: {g~b: E W}').resolved!;
    r.groups = r.groups.filter(g => g.id !== 'g');
    expect(() => checkTopology(bare, r)).toThrow(stale);
  });
});
