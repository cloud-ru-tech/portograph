import { afterAll, afterEach, type RunnerTask } from 'vitest';
import { closeTestSolvers } from './solver-lifetime.js';

// This setup file runs for each test file, even when the imported modules are reused.
afterEach(context => { if (context.task.result?.state === 'fail') closeTestSolvers(); });

// A failed beforeAll can leave a solver open without a failed test to close it.
const failed = (task: Readonly<RunnerTask>): boolean => task.result?.state === 'fail' || (task.type === 'suite' && task.tasks.some(failed));
// eslint-disable-next-line no-empty-pattern -- Vitest needs an object pattern in its first argument.
afterAll(({}, suite) => { if (failed(suite)) closeTestSolvers(); });
