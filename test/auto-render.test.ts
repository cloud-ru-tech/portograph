import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { drawingProblems, renderAutoDrawio, renderAutoPng, renderAutoSvg } from '../src/auto/render.js';
import type { Body, Caption, Drawing, Point, Terminal, Wire } from '../src/auto/types.js';

const caption = (text: string, font = 12, weight: 400 | 700 = 400): Caption => {
  const lines = text.split('\n');
  return { text, font, weight, lineHeight: font + 4, w: Math.max(...lines.map(l => l.length)) * font * 0.62, h: lines.length * (font + 4) };
};

function body(id: string, kind: 'node' | 'group', x: number, y: number, w: number, h: number, title: string, extra: Partial<Body> = {}): Body {
  const t = caption(title, kind === 'group' ? 12 : 12, 700);
  return { id, kind, x, y, w, h, title: t, margin: 0, titleBox: { x: x + (w - t.w) / 2, y: y + 8, w: t.w, h: t.h }, ...extra };
}

/** A terminal box centred on a point of the owner edge. */
function pin(id: string, owner: string, side: Terminal['side'], at: Point, kind: Terminal['kind'], active: boolean, label?: string): Terminal {
  const turned = side === 'N' || side === 'S';
  const lab = label === undefined ? undefined : caption(label, 10);
  const along = kind === 'named' ? Math.max(24, (lab?.w ?? 0) + 8) : 6;
  const across = kind === 'named' ? 14 : 6;
  const w = turned && kind === 'named' ? across : along, h = turned && kind === 'named' ? along : across;
  return { id, owner, side, kind, active, label: lab, x: at.x - w / 2, y: at.y - h / 2, w, h };
}

const centre = (t: Terminal): Point => ({ x: t.x + t.w / 2, y: t.y + t.h / 2 });

function sample(): Drawing {
  const site = body('site', 'group', 20, 40, 300, 220, 'Site & <lab>');
  const rack = body('rack', 'group', 40, 80, 200, 160, 'Rack', { parent: 'site' });
  const a = body('a', 'node', 60, 120, 120, 80, 'Core\n"edge" router', { parent: 'rack', role: 'core', class: 'router', icon: 'router' });
  const b = body('b', 'node', 420, 120, 120, 80, 'Peer', { class: 'switch' });
  const pins = [
    pin('a.p1', 'a', 'E', { x: 180, y: 140 }, 'named', true, 'eth0'),
    pin('a.p2', 'a', 'E', { x: 180, y: 180 }, 'named', false, 'eth1 <idle>'),
    pin('a.p3', 'a', 'S', { x: 120, y: 200 }, 'named', true, 'mgmt-port'),
    pin('b.p1', 'b', 'W', { x: 420, y: 140 }, 'named', true, 'ge-0/0'),
    pin('b.anon', 'b', 'W', { x: 420, y: 180 }, 'anonymous', true),
    pin('site.frame', 'site', 'E', { x: 320, y: 230 }, 'frame', true, 'uplink'),
    pin('b.idle', 'b', 'N', { x: 480, y: 120 }, 'anonymous', false),
  ];
  const [p1, , p3, q1, qa, frame] = pins as [Terminal, Terminal, Terminal, Terminal, Terminal, Terminal];
  const links: Wire[] = [
    { id: 'L1', from: 'a.p1', to: 'b.p1', primary: true, points: [centre(p1), centre(q1)],
      label: caption('10G & <lacp>\nsecond line', 10), labelBox: { x: 270, y: 116, w: 90, h: 24 } },
    { id: 'L2', from: 'site.frame', to: 'b.anon', primary: false, dash: '6,3', class: 'backup',
      points: [centre(frame), { x: 370, y: 230 }, { x: 370, y: 180 }, centre(qa)] },
    { id: 'L3', from: 'a.p3', to: 'site.frame', primary: false, label: caption('no box'),
      points: [centre(p3), { x: 120, y: 250 }, { x: 300, y: 250 }, { x: 300, y: 230 }, centre(frame)] },
  ];
  return {
    canvas: { x: 0, y: 0, w: 560, h: 280 },
    title: caption('Test & <net>', 16, 700), titleBox: { x: 200, y: 8, w: 160, h: 20 },
    items: [a, b, rack, site], pins, links,
  };
}

function parse(text: string) {
  const errors: string[] = [];
  const doc = new DOMParser({ onError: (_level, message) => { errors.push(message); } }).parseFromString(text, 'text/xml');
  expect(errors).toEqual([]);
  return doc;
}
const all = (doc: ReturnType<typeof parse>, tag: string): XmlElement[] => Array.from(doc.getElementsByTagName(tag));
const n = (e: XmlElement, a: string) => Number(e.getAttribute(a));

describe('renderAutoSvg', () => {
  const d = sample(), svg = renderAutoSvg(d), doc = parse(svg);
  const groups = all(doc, 'g');
  const byId = (id: string) => groups.find(g => g.getAttribute('data-id') === id)!;

  it('escapes every label and keeps multiline text', () => {
    expect(svg).not.toContain('<lab>');
    expect(svg).toContain('Site &amp; &lt;lab&gt;');
    expect(svg).toContain('10G &amp; &lt;lacp&gt;');
    const a = byId('a');
    expect(Array.from(a.getElementsByTagName('tspan')).map(t => t.textContent)).toEqual(['Core', '"edge" router']);
  });

  it('draws Snack cards and distinct tinted ports without changing the box geometry', () => {
    const site = byId('site').getElementsByTagName('rect')[0]!;
    expect([n(site, 'x'), n(site, 'y'), n(site, 'width'), n(site, 'height')]).toEqual([20, 40, 300, 220]);
    for (const t of d.pins.filter(p => p.kind === 'named')) {
      const r = byId(t.id).getElementsByTagName('rect')[0]!;
      expect([n(r, 'x'), n(r, 'y'), n(r, 'width'), n(r, 'height')]).toEqual([t.x, t.y, t.w, t.h]);
      expect(n(r,'rx')).toBe(2);
    }
    const fill = (id: string) => byId(id).getElementsByTagName('rect')[0]!.getAttribute('fill');
    expect(fill('a.p1')).not.toBe(fill('a.p2'));
    expect(n(site,'rx')).toBe(8);
    expect(fill('a.p1')).toBe('#e6dcf3');
    expect(fill('b.p1')).toBe('#dce3e8');
    expect(byId('a.p2').getAttribute('data-active')).toBe('false');
  });

  it('keeps the previous square, state-coloured boxes in classic mode', () => {
    const groups=all(parse(renderAutoSvg(d,'classic')),'g');
    const box=(id:string)=>groups.find(g=>g.getAttribute('data-id')===id)!.getElementsByTagName('rect')[0]!;
    expect(box('a.p1').hasAttribute('rx')).toBe(false);
    expect(box('a.p1').getAttribute('fill')).toBe(box('b.p1').getAttribute('fill'));
    expect(box('a.p2').getAttribute('fill')).not.toBe(box('a.p1').getAttribute('fill'));
  });

  it('turns a port label that only fits along a vertical box', () => {
    expect(byId('a.p3').getElementsByTagName('text')[0]!.getAttribute('transform')).toMatch(/^rotate\(-90 /);
    expect(byId('a.p1').getElementsByTagName('text')[0]!.hasAttribute('transform')).toBe(false);
  });

  it('draws anonymous and frame terminals as small dots on the owner edge', () => {
    for (const id of ['b.anon', 'site.frame', 'b.idle']) {
      const g = byId(id), c = g.getElementsByTagName('circle')[0]!, t = d.pins.find(p => p.id === id)!;
      expect(g.getElementsByTagName('rect').length).toBe(0);
      expect([n(c, 'cx'), n(c, 'cy')]).toEqual([centre(t).x, centre(t).y]);
      expect(n(c, 'r')).toBeLessThanOrEqual(4);
    }
    expect(byId('site.frame').getElementsByTagName('title')[0]!.textContent).toBe('uplink');
  });

  it('distinguishes primary cables and keeps dash lists through circular turns', () => {
    const lines = [...all(doc, 'polyline'),...all(doc,'path')];
    const get = (id: string) => lines.find(l => l.getAttribute('data-id') === id)!;
    expect(n(get('L1'), 'stroke-width')).toBeGreaterThan(n(get('L2'), 'stroke-width'));
    expect(get('L1').getAttribute('stroke')).not.toBe(get('L2').getAttribute('stroke'));
    expect(get('L2').getAttribute('stroke-dasharray')).toBe('6 3');
    expect(get('L2').getAttribute('d')).toBe('M320,230 L366,230 A4,4 0 0 0 370,226 L370,184 A4,4 0 0 1 374,180 L420,180');
    expect(get('L3').getAttribute('stroke-dasharray')).toBeNull();
  });

  it('draws a cable label only inside its measured box', () => {
    const labels = all(doc, 'g').filter(g => g.getAttribute('class') === 'pg-cable-label');
    expect(labels.map(g => g.getAttribute('data-cable'))).toEqual(['L1']);
    const r = labels[0]!.getElementsByTagName('rect')[0]!;
    expect([n(r, 'x'), n(r, 'y'), n(r, 'width'), n(r, 'height')]).toEqual([270, 116, 90, 24]);
    expect(labels[0]!.getElementsByTagName('tspan').length).toBe(2);
  });

  it('keeps icons as metadata and adds no unmeasured glyph', () => {
    expect(byId('a').getAttribute('data-icon')).toBe('router');
    expect(all(doc,'path').filter(p=>!p.hasAttribute('data-from'))).toHaveLength(0);
    expect(all(doc, 'image').length + all(doc, 'use').length).toBe(0);
  });

  it('paints frames behind children and terminals above cables', () => {
    const order = groups.map(g => g.getAttribute('data-id') ?? g.getAttribute('class'));
    expect(order.indexOf('site')).toBeLessThan(order.indexOf('rack'));
    expect(order.indexOf('rack')).toBeLessThan(order.indexOf('a'));
    expect(order.indexOf('pg-cables')).toBeLessThan(order.indexOf('pg-terminals'));
    expect(order.indexOf('pg-terminals')).toBeLessThan(order.indexOf('pg-cable-labels'));
  });

  it('uses the canvas as the view box without snapping', () => {
    const moved = sample();
    moved.canvas = { x: -10.5, y: -3.25, w: 580.5, h: 290 };
    const root = parse(renderAutoSvg(moved,'auto',{legend:false})).documentElement!;
    expect(root.getAttribute('viewBox')).toBe('-10.5 -3.25 580.5 290');
  });
});

describe('contract checks', () => {
  it('accepts the sample', () => expect(drawingProblems(sample())).toEqual([]));

  it('rejects duplicate ids, off-edge terminals, loose cable ends and bad dashes', () => {
    const d = sample();
    d.pins.push({ ...d.pins[0]! });
    d.pins[1] = { ...d.pins[1]!, x: d.pins[1]!.x - 5 };
    d.links[0] = { ...d.links[0]!, points: [{ x: 0, y: 0 }, d.links[0]!.points[1]!], dash: '4 x' };
    const problems = drawingProblems(d).join('\n');
    expect(problems).toContain('duplicate terminal id a.p1');
    expect(problems).toContain('terminal a.p2 is not on the E edge of a');
    expect(problems).toContain('cable L1 does not end at the centre of terminal a.p1');
    expect(problems).toContain('cable L1 has an invalid dash list');
    expect(() => renderAutoSvg(d)).toThrow(/Cannot render drawing/);
  });

  it('allows the same id for a terminal and a cable', () => {
    const d = sample();
    d.links[0] = { ...d.links[0]!, id: 'a.p1' };
    expect(drawingProblems(d)).toEqual([]);
    const doc = parse(renderAutoDrawio(d));
    const ids = [...all(doc, 'object'), ...all(doc, 'mxCell')].map(e => e.getAttribute('id')).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('renderAutoDrawio', () => {
  const d = sample(), text = renderAutoDrawio(d), doc = parse(text);
  const objects = all(doc, 'object');
  const object = (id: string) => objects.find(o => o.getAttribute('pg-id') === id)!;
  const inner = (id: string) => object(id).getElementsByTagName('mxCell')[0]!;
  const geometry = (id: string) => inner(id).getElementsByTagName('mxGeometry')[0]!;
  /** The cell a link end attaches to: the port cell of a named port, else the cell of the owner of the dot. */
  const terminal = (id: string) => {
    const t = d.pins.find(p => p.id === id)!;
    return object(t.kind === 'named' ? id.replace('.', ':') : t.owner).getAttribute('id');
  };

  it('omits redundant waypoints at both terminal faces while keeping the fan offsets',()=>{
    const drawing=sample(),w=drawing.links[0]!;
    const a=drawing.pins.find(p=>p.id===w.from)!,b=drawing.pins.find(p=>p.id===w.to)!;
    const start={x:a.x+a.w,y:centre(a).y+3},end={x:b.x,y:centre(b).y-3};
    w.points=[centre(a),start,{x:300,y:150},end,centre(b)];
    const out=parse(renderAutoDrawio(drawing,'classic'));
    const obj=all(out,'object').find(o=>o.getAttribute('pg-id')===w.id)!;
    const cell=obj.getElementsByTagName('mxCell')[0]!;
    const points=Array.from(cell.getElementsByTagName('mxPoint')).filter(p=>!p.hasAttribute('as'));
    expect(points.map(p=>[n(p,'x'),n(p,'y')])).toEqual([[300,150]]);
    expect(cell.getAttribute('style')).toContain('exitX=1;exitY='+((start.y-a.y)/a.h));
    expect(cell.getAttribute('style')).toContain('entryX=0;entryY='+((end.y-b.y)/b.h));
  });

  it('has unique ids and editable nested frames', () => {
    const ids = [...objects, ...all(doc, 'mxCell')].map(e => e.getAttribute('id')).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
    expect(inner('rack').getAttribute('parent')).toBe(object('site').getAttribute('id'));
    expect(inner('a').getAttribute('parent')).toBe(object('rack').getAttribute('id'));
    expect(inner('site').getAttribute('style')).toContain('container=1');
    // Child geometry is relative to the parent frame.
    expect([n(geometry('a'), 'x'), n(geometry('a'), 'y')]).toEqual([20, 40]);
    expect([n(geometry('rack'), 'x'), n(geometry('rack'), 'y')]).toEqual([20, 40]);
  });

  it('writes the schema 1 binding and multiline labels', () => {
    const root = objects.find(o => o.getAttribute('id') === '0')!;
    expect(root.getAttribute('pg-schema')).toBe('1');
    expect(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<mxfile host="portograph"><diagram id="pg-diagram"')).toBe(true);
    expect(object('a').getAttribute('pg-kind')).toBe('node');
    expect(object('a').getAttribute('id')).toBe('pg-node~a');
    expect(object('a').getAttribute('pg-class')).toBe('router');
    expect(object('a').getAttribute('pg-symbol')).toBe('router');
    expect(object('a').getAttribute('label')).toBe('Core\n"edge" router');
    expect(text).toContain('Core&#10;&quot;edge&quot; router');
    expect(object('site').getAttribute('pg-kind')).toBe('group');
    expect(object('site').getAttribute('label')).toBe('Site & <lab>');
    expect(object('a:p2').getAttribute('id')).toBe('pg-port~a~p2~1');
    expect(object('a:p2').getAttribute('pg-node')).toBe('a');
    expect(object('a:p2').getAttribute('pg-port')).toBe('p2');
    expect(object('a:p2').getAttribute('pg-side')).toBe('right');
    expect(object('a:p3').getAttribute('pg-side')).toBe('bottom');
    expect(object('L2').getAttribute('pg-class')).toBe('backup');
    // Every bound cell has a kind of the contract and no cell id of the older writer is left.
    const kinds = new Set(objects.map(o => o.getAttribute('pg-kind')).filter(Boolean));
    expect([...kinds].sort()).toEqual(['group', 'link', 'node', 'port']);
    expect(text).not.toMatch(/pg:|UserObject/);
  });

  it('binds each cable to its terminal cells', () => {
    for (const w of d.links) {
      const edge = inner(w.id);
      expect(edge.getAttribute('edge')).toBe('1');
      expect(edge.getAttribute('source')).toBe(terminal(w.from));
      expect(edge.getAttribute('target')).toBe(terminal(w.to));
      expect(object(w.id).getAttribute('pg-kind')).toBe('link');
    }
    expect(object('L1').getAttribute('pg-from')).toBe('a:p1');
    expect(object('L1').getAttribute('pg-to')).toBe('b:p1');
    // An anonymous port and a group end have no cell: the link names the node or the group and ends on its cell with a dot.
    expect(object('L2').getAttribute('pg-from')).toBe('site');
    expect(object('L2').getAttribute('pg-to')).toBe('b');
    expect(inner('L2').getAttribute('source')).toBe('pg-group~site');
    expect(inner('L2').getAttribute('target')).toBe('pg-node~b');
    expect(inner('L2').getAttribute('style')).toContain('startArrow=oval;startFill=1;startSize=6;endArrow=oval;endFill=1;endSize=6;');
    expect(inner('L1').getAttribute('style')).toContain('startArrow=none;endArrow=none;');
    expect(objects.filter(o => o.getAttribute('pg-kind') === 'port')).toHaveLength(4);
    // A dot with no connector stays as a mark of its owner, with no binding.
    const mark = all(doc, 'mxCell').find(c => c.getAttribute('id') === 'pg-mark~b~b.idle')!;
    expect(mark.getAttribute('parent')).toBe('pg-node~b');
    // A port is a child of its node. Its geometry is a fraction of the node and a px offset, so it stays on its face.
    expect(inner('a:p1').getAttribute('parent')).toBe(object('a').getAttribute('id'));
    const t = d.pins.find(p => p.id === 'a.p1')!, g = geometry('a:p1');
    const offset = g.getElementsByTagName('mxPoint')[0]!;
    expect([g.getAttribute('relative'), n(g, 'x'), n(g, 'y')]).toEqual(['1', 1, 0]);
    expect([n(offset, 'x'), n(offset, 'y')]).toEqual([t.x - 60 - 120, t.y - 120]);
  });

  it('stores the corners of the orthogonal runs and pins ends to terminal edges', () => {
    const points = Array.from(geometry('L3').getElementsByTagName('mxPoint')).filter(p => !p.hasAttribute('as'));
    // The link ends inward on the frame of its node, so the corners are relative to that frame (20, 40).
    expect(inner('L3').getAttribute('parent')).toBe('pg-group~site');
    expect(points.map(p=>[n(p,'x')+20,n(p,'y')+40])).toEqual([[120,250],[300,250],[300,230]]);
    const style = inner('L3').getAttribute('style')!;
    expect(style).toContain('exitX=0.5;exitY=1;exitPerimeter=0');
    // The dot of the group end is on the right edge of the group box (20, 40, 300 x 220), at y = 230.
    expect(style).toContain('entryX=1;entryY='+(190/220)+';entryPerimeter=0');
    expect(inner('L2').getAttribute('style')).toContain('dashPattern=6 3');
  });

  it('places a measured cable label at its box centre', () => {
    const g = geometry('L1');
    // Path runs y=140 from x=180+eth0/2 to 420-ge/2; label centre is (315,128).
    const from = d.pins.find(p => p.id === 'a.p1')!, to = d.pins.find(p => p.id === 'b.p1')!;
    const x0 = from.x + from.w, x1 = to.x, along = (315 - x0) / (x1 - x0);
    expect(n(g, 'x')).toBeCloseTo(2 * along - 1, 6);
    // Its distance is in `y`, positive on the left of the way of travel, so it turns with the link. No offset stays.
    expect(n(g, 'y')).toBeCloseTo(12, 6);
    expect(Array.from(g.getElementsByTagName('mxPoint')).filter(p => p.getAttribute('as') === 'offset')).toEqual([]);
    expect(object('L1').getAttribute('label')).toBe('10G & <lacp>\nsecond line');
    // A label with no measured place and the caption of a dot are generated tooltip text, escaped for draw.io HTML.
    expect(object('L3').getAttribute('label')).toBe('');
    expect(object('L3').getAttribute('tooltip')).toBe('no box\nuplink');
  });

  it('shifts world coordinates to the canvas origin', () => {
    const moved = sample();
    moved.canvas = { x: -40, y: -20, w: 640, h: 320 };
    const g = parse(renderAutoDrawio(moved)).getElementsByTagName('object');
    const b = Array.from(g).find(o => o.getAttribute('pg-id') === 'b')!.getElementsByTagName('mxGeometry')[0]!;
    expect([n(b, 'x'), n(b, 'y')]).toEqual([460, 140]);
  });
});

describe('renderAutoPng', () => {
  it('rasterizes the same SVG at the requested scale', () => {
    const png = renderAutoPng(sample(), 1.5, 'auto', {legend:false});
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(Math.round(560 * 1.5));
    expect(png.readUInt32BE(20)).toBe(Math.round(280 * 1.5));
    expect(() => renderAutoPng(sample(), 0)).toThrow(/positive/);
  });
});

// Set AUTO_RENDER_PREVIEW to a directory to write the sample as SVG and PNG for a visual check.
const preview = process.env['AUTO_RENDER_PREVIEW'];
it.runIf(preview !== undefined)('writes a preview', async () => {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(`${preview}/auto-render.svg`, renderAutoSvg(sample()));
  writeFileSync(`${preview}/auto-render.png`, renderAutoPng(sample(), 2));
});
