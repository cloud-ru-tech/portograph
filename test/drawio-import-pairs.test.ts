/**
 * Two edits on one drawing. `import-drawio` reads or names each of them: a frame that a person resized or moved, and a port that
 * the person also dragged. The files in `fixtures/drawio-import/edited` were saved by the draw.io editor after real mouse edits.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseInput } from '../src/parse.js';
import { checkLayoutText } from '../src/layout-file/check.js';
import { stringifyLayout } from '../src/layout-file/serialize.js';
import { routeLayout } from '../src/route/index.js';
import { renderDrawio } from '../src/render/drawio.js';
import { importDrawio } from '../src/drawio-import/index.js';
import { renderFormOne } from '../src/drawio-import/form-one.js';
import { Edit, fold } from './drawio-editor.js';

const FILES = 'test/fixtures/drawio-import/edited', FORMS = 'test/fixtures/drawio-import/form-1', GROUP_PORTS = 'test/fixtures/group-ports/import-keeps-frame-slots';
const text = (path: string) => readFileSync(path, 'utf8');
const saved = (name: string) => importDrawio(parseInput(text(`${FILES}/${name}.yaml`)), text(`${FILES}/${name}.drawio`));
/** The ports of an owner in a layout file: in one line for a small file, else one line for each owner. */
const portLine = (layout: string, owner: string) => new RegExp(`^ports: \\{(?:.*, )?${owner}: ([^,}]*)`, 'm').exec(layout)?.[1]
  ?? new RegExp(`^ports:\\n(?: {2}.*\\n)*? {2}${owner}: (.*)$`, 'm').exec(layout)?.[1];
async function open(yaml: string, layout: string, write = renderDrawio) {
  const input = parseInput(yaml), checked = checkLayoutText(input, layout);
  expect(checked.errors).toEqual([]);
  const { geometry, routes, errors } = await routeLayout(input, checked.resolved!);
  expect(errors).toEqual([]);
  const edit = new Edit(write(input, geometry, routes, { layout }));
  return { input, edit, canonical: stringifyLayout(checked.resolved!), read: () => importDrawio(input, edit.text()) };
}
/** A drag of a side of a frame or a node. A relative child keeps its fraction of it. */
function grow(edit: Edit, id: string, side: 'N' | 'E' | 'S' | 'W', by: number) {
  const g = edit.geometry(id), add = (key: string, v: number) => g.setAttribute(key, String(Number(g.getAttribute(key) || 0) + v));
  if (side === 'E' || side === 'W') add('width', by); else add('height', by);
  if (side === 'W') add('x', -by);
  if (side === 'N') add('y', -by);
}
const centre = (b: { x: number; y: number; w: number; h: number }) => [b.x + b.w / 2, b.y + b.h / 2] as const;

describe('a port that a person drags in a frame of another size', () => {
  it('keeps the order of two ports that never crossed, and names the drag', async () => {
    const { layout, reports, errors } = await saved('drag-after-taller-frame');
    expect(portLine(layout, 'rack')).toBe('E jack - jack#2 spare W align feed');
    expect(reports).toContainEqual(expect.stringMatching(/^port pg:port:rack\.jack#1: the pill moved along side E/));
    expect(errors).toEqual([]);
  });

  it('names a drop inside the frame, far from each side', async () => {
    const { layout, reports } = await saved('drop-inside-wider-frame');
    expect(portLine(layout, 'rack')).toBe('E jack - jack#2 spare W align feed');
    expect(reports).toContainEqual(expect.stringMatching(/^port pg:port:rack\.jack#2: the centre is off the frame line/));
  });

  it('reads a drag past another port, and one into a gap', async () => {
    const tall = () => open(text(`${FILES}/drag-after-taller-frame.yaml`), text(`${FILES}/drag-after-taller-frame.layout.yaml`));
    const past = await tall();
    grow(past.edit, 'rack', 'S', 90);
    past.edit.centreAt('pg:port:rack.jack#1', centre(past.edit.box('rack'))[0] + past.edit.box('rack').w / 2, (centre(past.edit.box('pg:port:rack.jack#2'))[1] + centre(past.edit.box('pg:port:rack.spare#1'))[1]) / 2);
    expect(portLine((await past.read()).layout, 'rack')).toBe('E jack#2 - jack spare W align feed');
    // The gap is past the middle of the side, so it stays at its distance from the lower corner, as the port below it does.
    const gap = await tall(), y = (port: string) => centre(gap.edit.box(`pg:port:rack.${port}`))[1], pitch = y('spare#1') - y('jack#2');
    grow(gap.edit, 'rack', 'S', 90);
    gap.edit.move('pg:port:rack.jack#2', 0, -pitch);
    const read = await gap.read();
    expect(read.reports.filter(r => r.startsWith('port '))).toEqual([]);
    expect(portLine(read.layout, 'rack')).toBe('E jack jack#2 - spare W align feed');
  });
});

const SIDES = ['N', 'E', 'S', 'W'] as const, across = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] } as const;
/** The centres of the ports of one side in their order on the drawing. */
const drawn = (edit: Edit, side: typeof SIDES[number], ports: string[]) => [...ports].sort((a, b) => centre(edit.box(`pg:port:${a}`))[side === 'N' || side === 'S' ? 0 : 1] - centre(edit.box(`pg:port:${b}`))[side === 'N' || side === 'S' ? 0 : 1]);

describe.each(['group', 'node'] as const)('two edits on a %s with ports', kind => {
  // Three ports on one side of `box`, with room around it.
  const yaml = kind === 'group'
    ? 'portograph: 3\ngroups: {box: {ports: [p, q, r]}, near: {}, far: {}}\nnodes: {m: {group: box}, n: {group: near}, o: {group: far}}\nlinks: []\n'
    : 'portograph: 3\ngroups: {out: {}}\nnodes: {box: {group: out, ports: [p, q, r]}, n: {group: out}, o: {group: out}}\nlinks: []\n';
  const layout = (side: string) => `layout: 1\nnodes: {${kind === 'group' ? 'm' : 'box'}: 3 3${kind === 'group' ? '' : ' fill'}, n: 1 1, o: 6 6}\nports: {box: ${side} p q r}\nlinks: {}\n`;
  const sheet = (side: string) => open(yaml, layout(side));
  const port = (name: string) => `pg:port:box.${name}#1`;
  const first: Record<string, (edit: Edit) => void> = {
    'wider at E': e => grow(e, 'box', 'E', 60), 'wider at W': e => grow(e, 'box', 'W', 60), 'taller at S': e => grow(e, 'box', 'S', 60), 'taller at N': e => grow(e, 'box', 'N', 60),
    'wider at E, folded at the end': e => grow(e, 'box', 'E', 60), 'folded and moved at the end': () => {},
    moved: e => { e.move('box', 9, 7); }, 'its port q wider': e => { const g = e.geometry(port('q')); g.setAttribute('width', String(e.box(port('q')).w + 6)); },
  };
  // Only a frame folds. Its ports are hidden then, so a person drags them before.
  const last = (edit: Edit, name: string) => {
    if (name.includes('folded')) fold(edit, 'box');
    if (name.includes('and moved')) edit.move('box', 9, 7);
  };
  const cases = SIDES.flatMap(side => Object.keys(first).filter(name => kind === 'group' || !name.includes('folded')).map(edit => [side, edit] as const));

  it.each(cases)('%s side, %s: no port report without a drag', async (side, name) => {
    const s = await sheet(side);
    first[name]!(s.edit); last(s.edit, name);
    const { layout, reports } = await s.read();
    // The centre is the place of a frame pill, so a wider one has moved.
    const own = kind === 'group' && name.startsWith('its port') ? reports.filter(r => !r.startsWith(`port ${port('q')}`)) : reports;
    expect(own.filter(r => r.startsWith('port '))).toEqual([]);
    expect(portLine(layout, 'box')).toBe(`${side} p q r`);
  });

  it.each(cases)('%s side, %s, then a drag past the next port: the order is read', async (side, name) => {
    const s = await sheet(side), [vertical, k] = side === 'E' || side === 'W' ? [true, 1] as const : [false, 0] as const;
    first[name]!(s.edit);
    const q = centre(s.edit.box(port('q'))), r = centre(s.edit.box(port('r'))), p = centre(s.edit.box(port('p')));
    const between = (q[k] + r[k]) / 2;
    s.edit.centreAt(port('p'), vertical ? p[0] : between, vertical ? between : p[1]);
    const order = drawn(s.edit, side, ['p#1', 'q#1', 'r#1'].map(x => `box.${x}`)).map(x => x.slice(4, 5)).join(' ');
    last(s.edit, name);
    const { layout, reports } = await s.read();
    const named = reports.some(x => x.startsWith(`port ${port('p')}`));
    expect(named || portLine(layout, 'box') === `${side} ${order}`, `${portLine(layout, 'box')} ${reports.join()}`).toBe(true);
    if (!named) expect(order).not.toBe('p q r');
  });

  it.each(cases)('%s side, %s, then a small drag along the side: a report names the port', async (side, name) => {
    const s = await sheet(side), vertical = side === 'E' || side === 'W';
    first[name]!(s.edit);
    s.edit.move(port('r'), vertical ? 0 : 5, vertical ? 5 : 0);
    last(s.edit, name);
    const { layout, reports } = await s.read();
    expect(portLine(layout, 'box')).toBe(`${side} p q r`);
    expect(reports.filter(r => r.startsWith('port ') && !r.startsWith(`port ${port('q')}`))).toEqual([expect.stringMatching(new RegExp(`^port ${port('r')}: the pill moved along side ${side}`))]);
  });

  it.each(cases)('%s side, %s, then a drop away from the side: a report names the port', async (side, name) => {
    const s = await sheet(side), [x, y] = across[side], b = () => s.edit.box('box');
    first[name]!(s.edit);
    const depth = side === 'E' || side === 'W' ? b().w * 0.45 : b().h * 0.45;
    s.edit.move(port('p'), -x * depth, -y * depth);
    const box = s.edit.box(port('p')), o = b(), inside = box.x > o.x && box.y > o.y && box.x + box.w < o.x + o.w && box.y + box.h < o.y + o.h;
    last(s.edit, name);
    const { reports } = await s.read();
    // On a small node a pill in the middle still touches a side.
    if (kind === 'group' || inside) expect(reports).toContainEqual(expect.stringMatching(new RegExp(`^port ${port('p')}`)));
  });

  it.each(cases)('%s side, %s, then a drag to the opposite side: the side is read', async (side, name) => {
    const s = await sheet(side), [x, y] = across[side], opposite = ({ N: 'S', S: 'N', E: 'W', W: 'E' } as const)[side];
    first[name]!(s.edit);
    const o = s.edit.box('box');
    s.edit.move(port('q'), -x * o.w, -y * o.h);
    last(s.edit, name);
    const { layout, reports } = await s.read(), named = reports.some(r => r.startsWith(`port ${port('q')}`));
    // A wider pill keeps its left edge, so its centre is 3 px beside the line of a frame after the same drag.
    const beside = kind === 'group' && (side === 'E' || side === 'W') && name.startsWith('its port');
    expect(named, reports.join()).toBe(beside);
    if (!named) expect(portLine(layout, 'box')).toMatch(new RegExp(`(^| )${opposite} q( |$)`));
  });
});

describe('the absolute ports of an older file', () => {
  it('keeps the present reading of a drag in a taller frame', async () => {
    const s = await open(text(`${FILES}/drag-after-taller-frame.yaml`), text(`${FILES}/drag-after-taller-frame.layout.yaml`), renderFormOne);
    grow(s.edit, 'rack', 'S', 90);
    s.edit.move('pg:port:rack.jack#1', 0, 50);
    expect((await s.read()).reports).toContainEqual(expect.stringMatching(/^port pg:port:rack\.jack#1: the pill overlaps pg:port:rack\.jack#2/));
  });
});

describe('the end of a link on a port', () => {
  it('names an end that a person moved off its port by an offset', async () => {
    const { reports } = await saved('pin-off-its-port');
    expect(reports).toEqual([expect.stringMatching(/^end a\.p~b: the from pin moved in drawio; the layout keeps the end on the port a\.p#1/)]);
  });

  it.each([['exitDx', 12], ['exitDy', -9], ['exitX', 0.5], ['exitY', 0]])('names a new %s', async (key, value) => {
    const s = await open(text(`${FILES}/pin-off-its-port.yaml`), text(`${FILES}/pin-off-its-port.layout.yaml`));
    s.edit.style('a.p~b', { [key]: value });
    expect((await s.read()).reports).toContainEqual(expect.stringMatching(/^end a\.p~b: the from pin moved/));
  });

  it('does not take a wider port as an edit of its link', async () => {
    const input = parseInput(text(`${FORMS}/every-route.yaml`));
    const { layout, reports } = await importDrawio(input, text(`${FILES}/wider-port-of-every-route.drawio`));
    expect(reports).toEqual([]);
    expect(layout).toBe(stringifyLayout(checkLayoutText(input, text(`${FORMS}/every-route.layout.yaml`)).resolved!));
  });

  it('reads a run that a person dragged on a link whose port is wider', async () => {
    const plain = await open(text(`${FORMS}/every-route.yaml`), text(`${FORMS}/every-route.layout.yaml`)), wide = await open(text(`${FORMS}/every-route.yaml`), text(`${FORMS}/every-route.layout.yaml`));
    for (const s of [plain, wide]) s.edit.waypoints('bent', s.edit.points('bent').map(([x, y]) => [x - 4, y]));
    const g = wide.edit.geometry('pg:port:sw.p1#1');
    g.setAttribute('width', String(Number(g.getAttribute('width')) + 30));
    const a = await plain.read(), b = await wide.read();
    expect(b.layout).toBe(a.layout);
    expect(b.reports).toEqual(a.reports);
  });
});

describe('a file whose form does not fit its cells', () => {
  const REFUSED = /^(?:auto|ends) /;
  it.each(['every-route', 'every-class'])('reads %s of the present form without its pg-form', async name => {
    const s = await open(text(`${FORMS}/${name}.yaml`), text(`${FORMS}/${name}.layout.yaml`));
    const { layout, reports } = await importDrawio(s.input, s.edit.text().replace(' pg-form="2"', ''));
    expect(reports).toEqual([expect.stringMatching(/^origin pg:root: /)]);
    expect(layout).toBe(s.canonical);
  });

  it('finds the present form in a file without any port or icon', async () => {
    const s = await open('portograph: 3\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[a, b]]\n', 'layout: 1\nnodes: {a: 1 1, b: 1 3}\nlinks: {a~b: E W}\n');
    expect((await importDrawio(s.input, s.edit.text().replace(' pg-form="2"', ''))).reports).toEqual([expect.stringMatching(/^origin pg:root: /)]);
  });

  it.each(['every-route', 'every-class'])('reads an older %s that has a pg-form', async name => {
    const input = parseInput(text(`${FORMS}/${name}.yaml`)), xml = text(`${FORMS}/${name}.drawio`).replace('pg-schema="1"', 'pg-schema="1" pg-form="2"');
    const { layout, reports } = await importDrawio(input, xml);
    expect(reports).toEqual([expect.stringMatching(/^origin pg:root: /)]);
    expect(reports.filter(r => REFUSED.test(r))).toEqual([]);
    expect(layout).toBe(stringifyLayout(checkLayoutText(input, text(`${FORMS}/${name}.layout.yaml`)).resolved!));
  });

  it('does not change the form for one changed style', async () => {
    const s = await open(text(`${FORMS}/every-route.yaml`), text(`${FORMS}/every-route.layout.yaml`));
    for (const id of ['gw', 'sw', 'srv', 'ap', 'x1', 'x2', 'x3']) s.edit.style(id, { points: '[[0,0,0]]' });
    expect((await s.read()).reports.filter(r => r.startsWith('origin '))).toEqual([]);
  });
});

describe('a port without a readable place', () => {
  it.each([[GROUP_PORTS, 'pg:port:fan.feed#1'], [GROUP_PORTS, 'pg:port:rack.jack#1'], [`${FORMS}/every-route`, 'pg:port:sw.p1#1']])('names it, in %s %s', async (source, id) => {
    const s = await open(text(`${source}.yaml`), text(`${source}.layout.yaml`)), g = s.edit.geometry(id);
    g.parentNode!.removeChild(g);
    expect((await s.read()).reports.filter(r => r.startsWith(`port ${id}: missing geometry`))).toHaveLength(1);
  });

  it('names a port whose place is not a number', async () => {
    const s = await open(text(`${FORMS}/every-route.yaml`), text(`${FORMS}/every-route.layout.yaml`));
    s.edit.geometry('pg:port:sw.p1#1').setAttribute('x', 'left');
    const { layout, reports } = await s.read();
    expect(reports).toContainEqual(expect.stringMatching(/^port pg:port:sw\.p1#1: missing geometry/));
    expect(layout).toBe(s.canonical);
  });
});

describe('a link that turns inside its port', () => {
  it('starts where it leaves the port, without the corner under it', async () => {
    const stem = 'test/fixtures/check/all-named-auto', s = await open(text(`${stem}.input.yaml`), text(`${stem}.layout.yaml`));
    const start = s.edit.end('a.p~c', 'exit'), pill = s.edit.box('pg:port:a.p#1'), next = s.edit.points('a.p~c')[0];
    const onEdge = Math.min(Math.abs(start[0] - pill.x), Math.abs(start[0] - pill.x - pill.w), Math.abs(start[1] - pill.y), Math.abs(start[1] - pill.y - pill.h));
    expect(onEdge).toBeLessThan(1e-6);
    if (next) expect(Math.hypot(next[0] - start[0], next[1] - start[1])).toBeGreaterThan(1);
    expect(await s.read()).toEqual({ layout: s.canonical, reports: [], errors: [] });
  });
});
