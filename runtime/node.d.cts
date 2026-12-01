/// <reference lib="esnext.disposable" />
import type { CreateElkAttempt } from './layout/elk-worker.js' with { 'resolution-mode': 'import' };
import type { CreateRouteAttempt } from './route/worker.js' with { 'resolution-mode': 'import' };
/** Create a real Node worker for each attempt. Pass this factory to skeleton(). */
export declare function createNodeElkFactory(): CreateElkAttempt;
/** Create a real terminable Node router worker. Pass this factory to route(). */
export declare function createNodeRouteFactory(): CreateRouteAttempt;
/** A warm ELK worker factory: pass it as `createElkAttempt` to `layout()`, one call at a time, and `close()` it when the batch is done. */
export interface WarmElkFactory {
  (): ReturnType<CreateElkAttempt>;
  /** End the worker. A later attempt throws. */
  close(): void;
  [Symbol.dispose](): void;
}
/** Create one warm ELK worker for many layouts. The caller owns it and must close it. */
export declare function createNodeWarmElkFactory(): WarmElkFactory;
