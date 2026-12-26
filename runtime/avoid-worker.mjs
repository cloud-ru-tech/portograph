/**
 * portograf libavoid worker. Adapted from `../portograph/runtime/avoid-worker.mjs` (`routeBatch`).
 *
 * `Router.processTransaction()` is synchronous WASM work. It runs here, in a worker thread, so that the host can
 * terminate the thread when its deadline ends. One message routes each batch in its own Router.
 * The host gives every shape, pin and endpoint in absolute pixels; this file decides nothing.
 */
import { parentPort } from 'node:worker_threads';

let loading;
function loadAvoid() {
  loading ??= (async () => {
    const { AvoidLib } = await import('libavoid-js');
    try { AvoidLib.getInstance(); } catch { await AvoidLib.load(); }
    return AvoidLib.getInstance();
  })();
  return loading;
}

/**
 * batch: { parameters: Record<string, number>, options: Record<string, boolean>, shapes: [{ id, x, y, w, h, pins: [{ classId, x, y, directions, exclusive }] }],
 *          connectors: [{ id, from: { shape, classId } | { x, y }, to: same }] }
 * Returns [{ id, points: [[x, y], ...] }].
 */
export function routeBatch(Avoid, batch) {
  const router = new Avoid.Router(Avoid.RouterFlag.OrthogonalRouting.value);
  const temporaries = [];
  const track = value => { temporaries.push(value); return value; };
  const point = (x, y) => track(new Avoid.Point(x, y));
  try {
    for (const [name, value] of Object.entries(batch.parameters ?? {})) {
      const parameter = Avoid.RoutingParameter[name];
      if (parameter === undefined) throw new Error(`Unknown libavoid routing parameter ${name}`);
      router.setRoutingParameter(parameter, value);
    }
    for (const [name, value] of Object.entries(batch.options ?? {})) {
      const option = Avoid.RoutingOption[name];
      if (option === undefined) throw new Error(`Unknown libavoid routing option ${name}`);
      router.setRoutingOption(option, value);
    }
    const shapes = new Map();
    for (const shape of batch.shapes) {
      const rectangle = track(new Avoid.Rectangle(point(shape.x, shape.y), point(shape.x + shape.w, shape.y + shape.h)));
      const ref = new Avoid.ShapeRef(router, rectangle);
      shapes.set(shape.id, ref);
      for (const pin of shape.pins ?? []) {
        // Offsets from the top-left corner of the (expanded) shape; the pin stays on the drawn box.
        const created = new Avoid.ShapeConnectionPin(ref, pin.classId, pin.x - shape.x, pin.y - shape.y, false, 0, pin.directions);
        created.setExclusive(pin.exclusive === true);
      }
    }
    const endpoint = value => value.shape === undefined
      ? track(new Avoid.ConnEnd(point(value.x, value.y)))
      : track(new Avoid.ConnEnd(shapes.get(value.shape), value.classId));
    const connectors = batch.connectors.map(c => ({ id: c.id, ref: new Avoid.ConnRef(router, endpoint(c.from), endpoint(c.to)) }));
    router.processTransaction();
    return connectors.map(({ id, ref }) => {
      const route = ref.displayRoute(), size = route.size(), points = [];
      try {
        for (let i = 0; i < size; i++) { const at = route.at(i); try { points.push([at.x, at.y]); } finally { at.delete(); } }
      } finally { route.delete(); }
      return { id, points };
    });
  } finally {
    for (const value of temporaries.reverse()) { try { value.delete(); } catch { /* already released */ } }
    router.delete();
  }
}

parentPort?.on('message', async batches => {
  try {
    const avoid = await loadAvoid();
    parentPort.postMessage({ ok: true, routes: batches.flatMap(batch => routeBatch(avoid, batch)) });
  } catch (error) {
    parentPort.postMessage({ ok: false, error: String(error && error.message ? error.message : error) });
  }
});
