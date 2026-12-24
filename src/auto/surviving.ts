import { centredPoints } from './terminal.js';
import { compose, finishDrawing } from './evaluate.js';
import type { Body, Drawing, Network, Terminal, Wire } from './types.js';

/** Removing links can make the old routes a strong placement on the new
 * topology. Use only geometry from the reference. Rebuild all content,
 * including idle flags and line styles, then check the whole drawing again.
 * If any surviving route lacks a reliable identity, rely on fresh search.
 * `errors` is not empty when the old boxes do not fit the new topology, for
 * example after a change of a text size: the caller records the refusal. */
export function survivingRoutes(net: Network, previous: Drawing) {
  if (!net.links.length || net.links.length >= previous.links.length) return;
  if (net.pins.some(p=>p.kind!=='named' || p.id.includes('#')) ||
      previous.pins.some(p=>p.id.includes('#'))) return;
  const bodies = new Map(previous.items.map(b=>[b.id,b]));
  const ports = new Map(previous.pins.map(p=>[p.id,p]));
  const wires = new Map(previous.links.map(w=>[w.id,w]));
  const items: Body[] = [], pins: Terminal[] = [], links: Wire[] = [];
  for (const item of net.items) {
    const b = bodies.get(item.id);
    if (!b || b.kind!==item.kind || b.parent!==item.parent || b.title.text!==item.title.text ||
        b.titleSide!==item.titleSide || b.stackedIcon!==item.stackedIcon || b.cardIcon!==item.cardIcon || b.mesh || item.mesh) return;
    const {x,y,w,h,titleBox} = b;
    // The halo is part of the saved geometry: a surviving chord may pass behind the title.
    items.push({...item,x,y,w,h,titleBox,...(b.titleHalo ? {titleHalo:b.titleHalo} : {})});
  }
  for (const pin of net.pins) {
    const p = ports.get(pin.id);
    if (!p || p.owner!==pin.owner || p.kind!==pin.kind || p.label?.text!==pin.label?.text) return;
    const {x,y,w,h,side,textRotation} = p;
    pins.push({...pin,x,y,w,h,side,textRotation});
  }
  for (const cable of net.links) {
    const wire = wires.get(cable.id);
    if (!wire || wire.from!==cable.from || wire.to!==cable.to) return;
    // An outer end is the last change of a finished drawing: the search
    // starts from the wire as it was drawn, with its ends at the centres.
    const points=centredPoints(wire,ports.get(cable.from)!,ports.get(cable.to)!);
    links.push({...cable,points,labelBox:wire.labelBox,...(wire.labelSegment===undefined?{}:{labelSegment:wire.labelSegment})});
  }
  const drawing = compose(net,{items,pins},links);
  const {metrics, errors} = finishDrawing(net,drawing);
  return {drawing,metrics,errors};
}
