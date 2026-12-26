import type { Geometry } from '../geometry/types.js';
import type { ResolvedLayout } from '../layout-file/types.js';
import { placeLabels } from '../geometry/place-labels.js';
import type { Routes } from '../route/types.js';
import type { InputDocument } from '../schema.js';
import { locationAt } from './diagnostics.js';
import type { Defect } from './diagnostics.js';

/** Only adapt the shared geometry records to CLI diagnostics; no second collision test. */
export function checkLabels(input: InputDocument, geometry: Geometry, routes: Routes, layout: ResolvedLayout) {
  const placed=placeLabels(input,geometry,routes,{ partial: true, layout });
  const defects:Defect[]=placed.collisions.map(c=>({code:c.code,ids:c.ids,location:locationAt(geometry,c.at),
    message:c.message.split(';')[0]!.replace(/^label-collision: /,''),hint:c.hint}));
  return {defects,width:placed.width,height:placed.height,ports:placed.ports};
}
