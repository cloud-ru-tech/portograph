import { afterAll, afterEach, inject } from 'vitest';

declare module 'vitest' {
  interface ProvidedContext {
    reuseTestSolvers?: boolean;
  }
}

const workerSolvers = new Set<() => void>();

export function closeTestSolvers(): void {
  for (const close of workerSolvers) close();
}

/** Reuse solvers only inside a fork whose project also reuses its modules. */
export function ownTestSolver(close: () => void): void {
  if (inject('reuseTestSolvers') === true) {
    if (workerSolvers.size === 0) process.once('exit', closeTestSolvers);
    workerSolvers.add(close);
  } else {
    afterAll(close);
    afterEach(context => { if (context.task.result?.state === 'fail') close(); });
  }
}
