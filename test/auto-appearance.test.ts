import {describe, expect, it} from 'vitest';
import {parse, migrate, layout, drawio, render, restoreFinalLayout, serializeLayoutModel, score, renderAutoPng} from '../src/index.js';

const source=`portograph: 2
groups:
  rack: {label: Core, tier: 0, titleSide: bottom}
nodes:
  edge: {group: rack, class: router, label: Core, ports: [wan, wan], description: 192.0.2.1}
  peer: {group: rack, class: tbr, label: Core, ports: [up, up]}
duos:
  pair: {nodes: [edge, peer], label: HA, titleSide: top, meta: {pairKey: paired}}
links:
  - [edge.wan#1, peer.up#1, {id: first, class: backup}]
  - [edge.wan#2, peer.up#2, {id: second, class: primary}]
css: |
  .node-body.router {fill: #fde68a}
  .node.router .pill {stroke: #b91c1c}
  .links > .link.backup .link-line {stroke-dasharray: 6 3}
  @media (prefers-color-scheme: dark) { .node-body.router {fill: #78350f} }
`;
const model=layout(parse(source));
const svg=render(model,{theme:'light'}), xml=drawio(model);
describe('automatic visual contracts',()=>{
  it('uses the exact authored name, independent secondary text and per-occurrence ports',()=>{
    expect(svg.match(/>Core<\/tspan>/g)).toHaveLength(3);
    expect(svg).not.toMatch(/Core \[|Core ·|Peer 1/);
    expect(svg).toContain('wan#1');
    expect(svg).toContain('wan#2');
    expect(svg).toMatch(/font-size="9" font-weight="400"[^>]+class="pg-description"/);
    expect(svg.match(/class="pg-tile"/g)).toHaveLength(2);
    expect(xml).toContain('id="pg-node~edge" label="Core"');
    expect(xml).toContain('id="pg-nodeDescription~edge" value="192.0.2.1"');
    const hidden=render(layout(parse('nodes: {n: {class: router, label: "", icon: "", description: spare}}')));
    expect(hidden).not.toContain('pg-tile');
    expect(hidden).toContain('>spare</tspan>');
  });
  it('measures a nested pair, anchors both titles and preserves two separately bound edges',()=>{
    const d=model.drawing;
    const frame=d.items.find(b=>b.duoId==='pair')!, rack=d.items.find(b=>b.id==='rack')!;
    expect(frame.parent).toBe(rack.id);
    expect(frame.titleBox.y).toBeLessThan(frame.y+frame.h/2);
    expect(rack.titleBox.y).toBeGreaterThan(rack.y+rack.h/2);
    expect(score(model).errors).toEqual([]);
    expect(d.links).toHaveLength(2);
    expect(xml.match(/pg-duo="pair"/g)).toHaveLength(4);
    expect(xml).toContain('pg-kind="duo-title" pg-of="pair"');
    expect(xml).toContain('pairKey="paired"');
    expect(xml).toContain('pg-from="edge:wan#2" pg-to="peer:up#2"');
  });
  it('applies paint to bodies, ports, cables and the matching swatch, including replay',()=>{
    expect(svg).toContain('fill="#fde68a"');
    expect(svg).toContain('stroke="#b91c1c"');
    expect(svg.match(/stroke-dasharray="6 3"/g)).toHaveLength(2);
    expect(xml).toContain('fillColor=light-dark(#fde68a,#78350f)');
    expect(xml.match(/dashPattern=6 3/g)).toHaveLength(2);
    expect(render(model,{theme:'dark'})).toContain('fill="#78350f"');
    expect(render(model)).toContain('fill:#78350f!important');
    const restored=restoreFinalLayout(serializeLayoutModel(model));
    expect(drawio(restored)).toBe(xml);
    expect(render(restored,{theme:'light'})).toBe(svg);
    expect(drawio(layout(parse(migrate(source))))).toBe(xml);
  });
  it('uses native shapes on devices and legend without changing attachment ids',()=>{
    const native=drawio(model,{icons:'cisco19'});
    expect(native.match(/shape=mxgraph.cisco19.rect/g)).toHaveLength(4);
    expect(native).toContain('prIcon=l2_switch');
    expect(native).toContain('pg-kind="node-icon" pg-of="peer"');
    expect(native).toContain('pg-legendRow~symbol:router');
    expect(drawio(model,{legend:false})).not.toContain('pg-legend');
    const png=renderAutoPng(model.drawing,1,'light');
    expect(png.readUInt32BE(20)).toBe(Math.round(Number(svg.match(/<svg [^>]*height="([.\d]+)"/)![1])));
    expect(png.readUInt32BE(20)).toBeGreaterThan(model.drawing.canvas.h);
  });
  it('keeps CSS out of markup and measurement',()=>{
    const hostile=layout({...model.document,css:'.node-body {fill:url(https://example.invalid/a); width:999px} </style><image />'});
    expect(render(hostile)).not.toMatch(/example.invalid|999px|<image/);
    expect(hostile.drawing).toEqual(model.drawing);
  });
  it('retains a group-only sheet and distinct shared port tracks',()=>{
    const groups=layout(parse('groups: {g: {role: core, label: Core}}\nnodes: {}'));
    expect(restoreFinalLayout(serializeLayoutModel(groups)).drawing).toEqual(groups.drawing);
    const parallel=layout(parse('nodes: {a: [p], b: [q]}\nlinks: [[a.p,b.q],[a.p,b.q],[a.p,b.q],[a.p,b.q]]'));
    expect(new Set(parallel.drawing.links.map(l=>JSON.stringify(l.points))).size).toBe(4);
    expect(drawio(parallel).match(/pg-kind="link"/g)).toHaveLength(4);
    expect(score(parallel).errors).toEqual([]);
  });
});
