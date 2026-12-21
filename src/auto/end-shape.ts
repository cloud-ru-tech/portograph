import { approach, debtSpan, sustained, visibleRuns } from './clearance.js';
import { span, type DetourScene } from './detour-scene.js';
import { expand } from './routing/labels.js';
import { clearance } from './strokes.js';
import type { Face, Point, Terminal, Wire } from './types.js';

import { angleDrift, reversal, shortLead } from './terminal.js';
// One full span on the clearance debt scale, in projected px.
const longRun=debtSpan;
// Visual heuristics for a glancing return along the port face.
const hookTurn=60; // degrees, inclusive
const hookSlope=2; // minimum tangent to normal ratio

export function endShape(a:Point,b:Point,c:Point,far:Point,face:Face) {
  const x=b.x-a.x,y=b.y-a.y,u=c.x-b.x,v=c.y-b.y;
  const dx=far.x-a.x,dy=far.y-a.y;
  const away=x*dx+y*dy<0;
  const turn=Math.atan2(Math.abs(x*v-y*u),x*u+y*v)*180/Math.PI;
  const short=Math.hypot(x,y)<shortLead;
  const row=face==='N'||face==='S';
  const tangent=row?x:y, normal=row?y:x;
  // A hook goes back along the face for at least one sustained contact
  // (16 px). The 2:1 slope and 60 degree turn are visual heuristics.
  const hook=short && !away && turn>=hookTurn-angleDrift && tangent*(row?dx:dy)<0 &&
    Math.abs(tangent)>=sustained && Math.abs(tangent)>=hookSlope*Math.abs(normal);
  return {away,hairpin:short && away && turn>reversal+angleDrift,hook};
}

export function ends(w:Wire,a:Terminal,b:Terminal) {
  const runs=visibleRuns(w,a,b);
  if(!runs.length) return;
  const first=runs[0]!,last=runs.at(-1)!;
  return [
    endShape(first.a,first.b,runs[1]?.b??first.b,last.b,a.side),
    endShape(last.b,last.a,runs.at(-2)?.a??last.a,first.a,b.side),
  ] as const;
}

export type Ends=NonNullable<ReturnType<typeof ends>>;
export const defects=(e:Ends)=>e.filter(t=>t.hairpin || t.hook).length;

export function improvesEnds(old:Ends,next:Ends) {
  return defects(next)<defects(old) && next.every((t,i)=>
    (!t.hairpin || old[i]!.hairpin) && (!t.hook || old[i]!.hook));
}

// Keep the longest same-side approach for each unrelated neighbour.
// Track spans with sustained ink overlap separately, so a shorter span
// cannot hide a new, more severe contact.
type Close=Map<string,{length:number;overlap:number}>;
// `terminal` gives the box at which a neighbour's runs are clipped. The default is the
// routing reservation of the scene; a pass that clips the measured wire at its painted
// names (`visibleTerminal`) gives the same clip for the neighbour, so both strokes are
// compared as the exports paint them. The scene's obstacles stay as they are.
export function closeRuns(w:Wire,a:Terminal,b:Terminal,scene:DetourScene,terminal:(t:Terminal)=>Terminal=t=>t) {
  type Run=ReturnType<typeof visibleRuns>[number];
  const others=new Map<Wire,Map<number,Run>>();
  return (wire:Wire,start:Terminal,end:Terminal)=>{
    const close:Close=new Map();
    for(const run of visibleRuns(wire,start,end)) {
      if(run.length<longRun) continue;
      scene.occupied(expand(span(run.a,run.b),clearance),s=>{
        if(s.w===w) return false;
        const u=scene.pins.get(s.w.from)!,v=scene.pins.get(s.w.to)!;
        if(u.owner===a.owner || u.owner===b.owner || v.owner===a.owner || v.owner===b.owner) return false;
        let runs=others.get(s.w);
        if(!runs) {
          runs=new Map(visibleRuns(s.w,terminal(u),terminal(v)).map(r=>[r.i,r]));
          others.set(s.w,runs);
        }
        const t=runs.get(s.i);
        if(!t) return false;
        // On equal lengths neither projection owns the pair. Keep the
        // larger span in each severity class, independent of the mover.
        const spans=[approach(run,t)];
        if(run.length===t.length) spans.push(approach(t,run));
        for(const near of spans) if(near && near.length>=longRun) {
          const prior=close.get(s.w.id);
          close.set(s.w.id,{length:Math.max(prior?.length??0,near.length),
            overlap:Math.max(prior?.overlap??0,near.contact>=sustained?near.length:0)});
        }
        return false;
      });
    }
    return close;
  };
}

export function preservesGaps(before:Close,after:Close) {
  for(const [id,run] of after) {
    const old=before.get(id);
    if(!old || run.length>old.length || run.overlap>old.overlap) return false;
  }
  return true;
}
