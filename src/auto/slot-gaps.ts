import { detourScene, type DetourScene } from './detour-scene.js';
import { closeRuns, preservesGaps } from './end-shape.js';
import type { Drawing, Network, Wire } from './types.js';

// Check each changed wire against the entire simultaneous move.
export function keepsSlotGaps(net:Network,before:Drawing,after:Drawing,prior:Wire[]) {
  const old=detourScene(before,net),next=detourScene(after,net);
  const links=new Map(after.links.map(w=>[w.id,w]));
  function gaps(w:Wire,scene:DetourScene) {
    const a=scene.pins.get(w.from)!,b=scene.pins.get(w.to)!;
    return closeRuns(w,a,b,scene)(w,a,b);
  }
  return prior.every(w=>preservesGaps(gaps(w,old),gaps(links.get(w.id)!,next)));
}
