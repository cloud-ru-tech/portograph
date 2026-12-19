import { evaluate } from './evaluate.js';
import { alignLinkLabels } from './link-labels.js';
import type { Drawing, Network } from './types.js';

// Use the same checked caption placement for wiring decisions and export.
// Cache per caller. Keep the unaligned drawings for selection and deduplication.
export function finalLabels(net:Network) {
  const checked=new WeakMap<Drawing,Drawing>();
  return (drawing:Drawing)=>{
    const prior=checked.get(drawing);
    if(prior) return prior;
    const aligned=alignLinkLabels(drawing);
    const result=aligned!==drawing && !evaluate(net,aligned).errors.length ? aligned : drawing;
    checked.set(drawing,result);
    return result;
  };
}
