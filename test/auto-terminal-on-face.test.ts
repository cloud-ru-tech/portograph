import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork } from '../src/auto/index.js';
import { drawingProblems } from '../src/auto/render.js';
import { center } from '../src/auto/place.js';
import type { Drawing } from '../src/auto/types.js';

// A terminal stands on its face with its whole box, not only its centre:
// stage 5 and the render contract ask one predicate (`onFace`).
it('rejects a named port whose centre is on its face but whose box leaves it at a corner',()=>{
  const doc=parse(readFileSync('goldens/synthetic/a-named-end-moves-to-the-place-its-chord-leaves-from.yaml','utf8'));
  const net=makeNetwork(doc),{recommended}=autoLayout(doc);
  const d:Drawing=recommended.drawing;
  expect(evaluate(net,d).errors).toEqual([]);
  expect(drawingProblems(d)).toEqual([]);
  const linked=new Set(d.links.flatMap(w=>[w.from,w.to]));
  const p=d.pins.find(t=>t.kind==='named' && linked.has(t.id) && (t.side==='E' || t.side==='W'))!;
  const owner=d.items.find(b=>b.id===p.owner)!;
  // The centre 2 px below the top corner of the face: half the box is above the corner.
  const moved={...p,y:owner.y+2-p.h/2};
  expect(p.h/2).toBeGreaterThan(2+1);
  const at=center(moved),was=center(p);
  const links=d.links.map(w=>({...w,points:w.points.map(q=>q.x===was.x && q.y===was.y ? at : q)}));
  const broken={...d,pins:d.pins.map(t=>t.id===p.id ? moved : t),links};
  expect(evaluate(net,broken).errors).toContain('Detached port '+p.id);
  expect(drawingProblems(broken)).toContain(`terminal ${p.id} is not on the ${p.side} edge of ${p.owner}`);
});
