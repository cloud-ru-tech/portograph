import { checkFrameSides } from '../auto/frame-sides.js';
import type { ClippingTerminal } from '../auto/terminal.js';
import type { framePortBoxes } from '../geometry/port-box.js';
import { endpointPort } from '../layout-file/ends.js';
import type { Endpoint, InputDocument } from '../schema.js';
import { frameExit, linkEnds, otherEnd } from './frame-pins.js';
import type { RoutedLink } from './types.js';

/** Check a fallback path against the painted frame ports, even if the router is not the source of the path. */
export function autoFrameFaults(input: InputDocument, ports: ReturnType<typeof framePortBoxes>,
  io: { from: Endpoint; to: Endpoint }, route: Pick<RoutedLink, 'points'>) {
  const boxAt = (which: 'from' | 'to'): ClippingTerminal => {
    const box = ports.get(endpointPort(io[which]) ?? '')?.box;
    return box ? { kind: 'named', ...box } : { kind: 'anonymous', x: 0, y: 0, w: 0, h: 0 };
  };
  return linkEnds.flatMap((which, i) => {
    const end = io[which], port = endpointPort(end);
    if (!('group' in end) || !port) return [];
    const pin = ports.get(port);
    const fault = pin ? checkFrameSides({ points: route.points.map(([x, y]) => ({ x, y })) },
      [boxAt('from'), boxAt('to')], i === 0 ? 0 : 1, pin.frame.box, pin.side,
      frameExit(input, end, io[otherEnd[which]], pin.side) !== pin.side, true) : 'missing';
    if (!fault) return [];
    const message = fault === 'missing' ? `group port ${port} has no name box`
      : fault === 'departure' ? `the first visible run at group port ${port} leaves in the wrong direction or is blocked`
      : `the route crosses the frame of its own end at group port ${port}`;
    return [{ which, port, group: end.group, message }];
  });
}
