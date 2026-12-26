import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { checkLayoutText, checkPicture, measureText, parseInput, placeLabels, renderDrawio, renderSvg, routeLayout } from '../src/index.js';

const fixture = (name: string) => readFileSync('test/fixtures/group-ports/' + name + '.yaml', 'utf8');
const input = fixture('frame-port-label-room'), layout = fixture('frame-port-label-room.layout');
async function draw(source = input, text = layout) {
  const doc = parseInput(source), checked = checkLayoutText(doc, text);
  expect(checked.errors).toEqual([]);
  const resolved = checked.resolved!, result = await routeLayout(doc, resolved);
  return { doc, resolved, result, ...result };
}

it.each([
  ['L2', fixture('frame-fallback-diagnostics'), fixture('frame-fallback-diagnostics.layout'), 'L1'],
  ['a~a.p', 'portograph: 3\ngroups: {g: {ports: [q]}}\nnodes: {a: {group: g, ports: [p]}, b: {group: g}}\nlinks: [[a, a.p], [a.p, b]]',
    'layout: 1\nnodes: {a: 1 1, b: 1 2}\nports: {a: E p, g: S q}\nlinks: {a~a.p: auto, a.p~b: P W}', 'a.p~b'],
])('preview names and omits the undrawn link %s', (missing, source, text, kept) => {
  const dir = mkdtempSync(join(tmpdir(), 'pg-frame-preview-'));
  try {
    const file = join(dir, 'input.yaml'), sheet = join(dir, 'layout.yaml'), out = join(dir, 'sheet.svg');
    writeFileSync(file, source);
    writeFileSync(sheet, text);
    const run = spawnSync(process.execPath, ['bin/portograph.mjs', 'render', file, '--layout', sheet, '--preview', '-o', out], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('preview: link ' + missing);
    expect(run.stderr).not.toContain('do not match this topology');
    const svg = readFileSync(out, 'utf8');
    expect(svg).toContain('id="' + kept + '"');
    expect(svg).not.toContain('id="' + missing + '"');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('centres the default label on the visible run beside a turned name', async () => {
  const {doc, geometry, routes, resolved, result} = await draw(fixture('frame-visible-label'), fixture('frame-visible-label.layout'));
  const placed = placeLabels(doc, geometry, routes);
  // The final segment is longest only if its hidden part counts.
  const [from, bend] = routes.links[0]!.points;
  expect(placed.links[0]!.label.middle).toEqual([from![0], (from![1] + bend![1]) / 2]);
  expect(checkPicture(doc, resolved, result).defects).toEqual([]);
});

it('centres horizontal draw.io labels on the shortened line and fits the larger font', async () => {
  const { doc, geometry, routes } = await draw();
  const pill = placeLabels(doc, geometry, routes).ports[0]!;
  expect(pill.box.w).toBeGreaterThan(measureText(pill.port.name, {fontSize: 18}).width);
  expect(renderDrawio(doc, geometry, routes)).toMatch(/id="supply"[^]*?<mxGeometry x="0" y="0" relative="1"/);
});

it('refuses missing idle records and two independently valid but different port lists', async () => {
  const { doc, geometry, routes } = await draw();
  const extra = parseInput(input.replace('nodes:', '      - more\nnodes:'));
  const stale = expect.objectContaining({ code: 'layout-topology' });
  expect(() => renderSvg(extra, geometry, routes)).toThrow(stale);
  const shifted = structuredClone(routes);
  shifted.ports![1]!.at[0] += 1;
  expect(() => renderSvg(doc, geometry, shifted)).toThrow(stale);
});

it('ignores a cached picture with the idle port on a different side', async () => {
  const a = await draw(), b = await draw(input, layout.replace('S spare', 'E spare'));
  const placed = placeLabels(a.doc, a.geometry, a.routes);
  expect(renderSvg(b.doc, b.geometry, b.routes, { placed })).toEqual(renderSvg(b.doc, b.geometry, b.routes));
});

it('counts one wrong visible departure per fan end and no collision with its own box', async () => {
  const a = await draw('portograph: 3\ngroups: {west: {}, east: {ports: [out]}}\nnodes: {a: {group: west}, b: {group: west}}\nlinks: [[east.out, a], [east.out, b]]',
    'layout: 1\nnodes: {a: 1 1, b: 2 1}\ngroups: {east: 1-2 2}\nports: {east: E out}\nlinks: {east.out~a: P E, east.out~b: P E}');
  expect(checkPicture(a.doc, a.resolved, a.result).defects.map(d => d.code)).toEqual(['route-attachment', 'route-attachment']);
});

it('checks the face where a hidden turn emerges even if its visible run points the right way', async () => {
  const a = await draw();
  const w = a.routes.links[0]!, [x,y] = w.points.at(-1)!, far = w.points[0]!;
  const depth = a.geometry.groups[1]!.portPills!['core.a-long-uplink-name#1']!.width / 2;
  w.points = [far, [x+depth-30,y+60], [x+depth-2,y+3], [x-1,y], [x,y]];
  expect(checkPicture(a.doc, a.resolved, a.result).defects).toContainEqual(expect.objectContaining({code:'route-attachment', ids:expect.arrayContaining(['supply'])}));
});

it('checks adjacent sides of the same frame and reports a body overlap once', async () => {
  const a = await draw(), frame = a.geometry.groups[1]!.box;
  for (const places of [a.geometry.ports!, a.routes.ports!]) places[1]!.at = [frame.x+2,frame.y+frame.h];
  const node = a.geometry.nodes[0]!;
  node.box.x = frame.x-node.box.w/2;
  node.box.y = frame.y+frame.h-node.box.h/2;
  const hits = checkPicture(a.doc, a.resolved, a.result).defects.filter(d => d.code === 'label-collision' && d.ids.includes('core.spare#1'));
  expect(hits.filter(d => d.ids.includes('core'))).toHaveLength(1);
  expect(hits.filter(d => d.ids.includes(node.id))).toHaveLength(1);
});

it('counts the node obstruction once and hides only the offset lead of an attached node port', async () => {
  const a = await draw('portograph: 3\ngroups: {g: {}}\nnodes: {a: {group: g, ports: [p]}, b: {group: g}, c: {group: g}}\nlinks: [[b, c], [a.p, c]]',
    'layout: 1\nnodes: {b: 1 1, a: 1 2, c: 1 3}\nports: {a: W p}\nlinks: {b~c: E W direct, a.p~c: P W h1}');
  const collisions = () => placeLabels(a.doc, a.geometry, a.routes).collisions.filter(c => c.ids.includes('a.p#1'));
  expect(collisions()).toEqual([]);
  const wire = a.routes.links[1]!, [x,y] = wire.points[0]!;
  wire.points[0] = [x,y+1];
  expect(collisions()).toEqual([]);
  wire.points.splice(1,0,[x-20,y+1],[x-20,y+2],[x-2,y+2]);
  expect(collisions()).toHaveLength(1);
});

it('keeps group port roles in stable legend order', async () => {
  const roles = ['{name: z, class: zeta}', '{name: m, class: alpha}'];
  for (const order of [roles, [...roles].reverse()]) {
    const a = await draw('portograph: 3\ngroups: {core: {ports: [' + order.join(', ') + ']}}\nnodes: {a: {group: core}}\nlinks: []',
      'layout: 1\nnodes: {a: 1 1}\nports: {core: W z m}\nlinks: {}');
    const svg = renderSvg(a.doc, a.geometry, a.routes);
    expect([...svg.matchAll(/<g data-kind="port" data-class="([^"]*)">/g)].map(m => m[1])).toEqual(['alpha', 'zeta']);
  }
});

it('limits the shared class warning to fixed node fonts', () => {
  const doc = parseInput(input.replace('source: {group: field}', 'source: {group: field, class: large}'));
  const warning = checkLayoutText(doc, layout).warnings[0]!;
  expect(warning.message).toContain('group ports');
  expect(warning.message).not.toContain('large are not applied');
});

it('requires valid port identities even for an omitted preview wire', async () => {
  const { doc, geometry, routes } = await draw();
  const missing = { ...routes, links: routes.links.slice(1) };
  expect(renderSvg(doc, geometry, missing, { preview: true })).toContain('id="branch"');
  const stale = expect.objectContaining({ code: 'layout-topology' });
  expect(() => renderDrawio(doc, geometry, { ...missing, ports: routes.ports!.slice(0, 1) }, { preview: true })).toThrow(stale);
  doc.links[0]!.to = { group: 'core', port: 'unknown' };
  expect(() => renderSvg(doc, geometry, missing, { preview: true })).toThrow(stale);
});

it('keeps an authored non-default fraction on its stored segment', async () => {
  const {doc, geometry, routes} = await draw(input, layout.replace('E P', 'E P @0.3'));
  const [a,b] = routes.links[0]!.points;
  expect(placeLabels(doc, geometry, routes).links[0]!.label.middle).toEqual([a![0] + 0.3*(b![0]-a![0]), a![1]]);
});

it('reports a moved frame attachment once even when the last bend crosses its displaced box', async () => {
  const { doc, geometry, routes, resolved, result } = await draw();
  const id = 'core.a-long-uplink-name#1';
  const w = routes.links[0]!, [x,y] = w.points.at(-1)!;
  // Both lists agree. Only the independent attachment check sees the split.
  for (const list of [geometry.ports!, routes.ports!]) list[0]!.at = [x, y+20];
  w.points = [w.points[0]!, [x-120, y+20], [x-10,y], [x,y]];
  const errors = checkPicture(doc, resolved, result).defects.filter(d => d.ids.includes('supply') && d.ids.includes(id));
  expect(errors.map(d => d.code)).toEqual(['route-attachment']);
});
