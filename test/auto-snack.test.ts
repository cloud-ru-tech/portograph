import {snapshotNetwork} from '../src/auto/network.js';
import {placeScene} from '../src/auto/place.js';
import {placeGrid} from '../src/auto/grid.js';
import {routeCables} from '../src/auto/route.js';
import {compose} from '../src/auto/evaluate.js';
import { describe, expect, it } from 'vitest';
import { layout, makeNetwork, measureText, restoreFinalLayout, score, serializeLayoutModel, autoLayout, parseTopology, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/index.js';
import { parseTheme } from '../src/auto/snack.js';

const doc=parseTopology(`sheet: {nodeContent: card}
nodes:
  edge: {class: router, ports: [wan, {name: service, class: mgmt}, spare]}
  net: {class: provider, ports: [a]}
  rr: {class: rr, ports: [b]}
links: [[edge.wan,net.a],[edge.service,rr.b]]`);
const d=autoLayout(doc).recommended.drawing;

describe('Snack exports',()=>{
  it('reserves class tiles during placement and applies port roles over class washes',()=>{
    const svg=renderAutoSvg(d,'light');
    expect(svg.match(/class="pg-tile"/g)).toHaveLength(3);
    expect(svg).toContain('style="background:#eeeff3"');
    for(const colour of ['#fdfdfd','#aa6cc1','#5388d1','#a56425','#fed8b8','#e6dcf3'])
      expect(svg).toContain('fill="'+colour+'"');
    const xml=renderAutoDrawio(d,'light');
    expect(xml).toContain('id="pg-icon~edge"');
    expect(xml).toContain('fillColor=light-dark(#fed8b8,#fed8b8)');
    expect(xml).toContain('arcSize=16');
    expect(xml).toContain('arcSize=4');
    expect(xml).toContain('source="pg-port~edge~wan~1"');
    expect(renderAutoSvg(d,'print')).toContain('fill="#ececec"');
    expect(renderAutoDrawio(d,'print')).toContain('fillColor=light-dark(#ececec,#ececec)');
  });
  it('supports responsive and fixed exports with identical saved geometry',()=>{
    const saved=saveAutoLayout(doc,d);
    expect(renderAutoSvg(d)).toContain('prefers-color-scheme:dark');
    expect(renderAutoSvg(d)).toContain('class="pg-snack"');
    expect(renderAutoSvg(d)).toContain('@media print');
    expect(renderAutoDrawio(d)).toContain('light-dark(#eeeff3,#1c1c24)');
    for(const [mode,background] of [['light','#eeeff3'],['dark','#1c1c24'],['print','#ffffff']] as const){
      const restored=restoreAutoLayout(doc,saved);
      const svg=renderAutoSvg(restored,mode);
      expect(svg).toContain('style="background:'+background+'"');
      expect(svg).not.toContain('@media');
      expect(renderAutoDrawio(restored,mode)).toContain('background="light-dark('+background+','+background+')"');
      expect(saveAutoLayout(doc,restored)).toBe(saved);
    }
    expect(()=>parseTheme('neon')).toThrow('--theme');
  });
  it('can reopen a text-only snapshot created before card icon measurement',()=>{
    // Recreate the old text-only measurements even though fresh drawings now stack icons.
    const net=snapshotNetwork(doc,{...d,items:[]});
    const scene=placeScene(net,placeGrid,0);
    const old=compose(net,scene,routeCables(net,scene));
    const saved=saveAutoLayout(doc,old);
    const restored=restoreAutoLayout(doc,saved);
    expect(restored).toEqual(old);
    expect(renderAutoSvg(restored)).not.toContain('pg-tile');
  });
});

describe('compact port labels', () => {
  it('measures the 0.5.1 Verdana box separately from the routing clearance', () => {
    const net = makeNetwork(parseTopology('nodes: {sw: [eth0, a, sfp, sfp, very-long-name]}\nlinks: []'));
    const [eth, short, one, two, long] = net.pins;
    expect(eth).toMatchObject({ w: 35, h: 16, label: { w: 27, h: 11, font: 9, weight: 400, lineHeight: 11 } });
    expect(short!.label!.w).toBeLessThanOrEqual(short!.w);
    expect([one?.label?.text, two?.label?.text]).toEqual(['sfp#1', 'sfp#2']);
    expect(long?.label?.w).toBe(Math.ceil(measureText('very-long-name', {fontSize: 9}).width + 6));
  });

  it('matches SVG and editable draw.io typography, tint and vertical alignment', () => {
    const model = layout(parseTopology('nodes: {edge: {class: router, ports: [eth0]}}\nlinks: []'));
    const svg = renderAutoSvg(model.drawing, 'light');
    expect(svg).toContain('font-size="9" font-weight="400"');
    expect(svg).toMatch(/width="27" height="11" rx="2"|width="11" height="27" rx="2"/);
    expect(svg).toContain('rx="2" fill="#e6dcf3" stroke="#787b8a" stroke-width="1"');
    const xml = renderAutoDrawio(model.drawing, 'light');
    expect(xml).toMatch(/width="27" height="11" relative="1"|width="11" height="27" relative="1"/);
    expect(xml).toContain('fontSize=9;fontStyle=0;');
    // The SVG baseline asks for 0.097 px. draw.io cuts a spacing to a whole number, so the file has none.
    const pill = xml.match(/pg-kind="port"[^>]*><mxCell [^>]*style="([^"]*)"/)?.[1];
    expect(pill).toContain('fontSize=9;');
    expect(pill).not.toContain('spacingTop');
    expect(xml).toContain('arcSize=4;fillColor=light-dark(#e6dcf3,#e6dcf3);strokeColor=light-dark(#787b8a,#787b8a);');
    const saved = serializeLayoutModel(model);
    expect(renderAutoSvg(restoreFinalLayout(saved).drawing, 'light')).toEqual(svg);
  });

  it('retains the larger pre-change boxes on replay and rejects an incorrect box', () => {
    const model = layout(parseTopology('nodes: {router: [eth0]}\nlinks: []'));
    const p = model.drawing.pins[0]!;
    const size = p.textRotation === -90 ? { w: 16, h: 35 } : { w: 35, h: 16 };
    p.x += (p.w - size.w) / 2;
    p.y += (p.h - size.h) / 2;
    Object.assign(p, size, { label: {text: 'eth0', font: 10, weight: 700, w: 30, h: 13, lineHeight: 13} });
    const saved = serializeLayoutModel(model);
    const replay = restoreFinalLayout(saved);
    expect(score(replay).errors).toEqual([]);
    expect(serializeLayoutModel(replay)).toBe(saved);
    p.w++;
    expect(() => serializeLayoutModel(model)).toThrow(/^Cannot save invalid drawing: port router\.eth0 w is \d+ in the drawing and must be \d+$/);
  });
});
