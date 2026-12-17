import { evaluate } from './evaluate.js';
import { alignLinkLabels } from './link-labels.js';
import type { Drawing, Network } from './types.js';

// The block decision and export must see the same checked caption boxes.
// Cache only for this selection. Keep the unaligned drawings for deduplication.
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
