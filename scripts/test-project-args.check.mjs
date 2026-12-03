import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expandTestProjectArgs } from './test-project-args.mjs';

test('each public project selection includes the isolated files of its timeout group', () => {
  const original = ['--project', 'slow', '-p=Heavy', '--project=def*', 'test/example.test.ts'];
  assert.deepEqual(expandTestProjectArgs(original), [
    '--project=slow', '--project=slow-isolated', '--project=Heavy', '--project=heavy-isolated',
    '--project=def*', '--project=isolated', 'test/example.test.ts',
  ]);
});

test('exclusions keep their scope and the runner leaves raw tokens and other projects alone', () => {
  const args = ['-p', '!default', '--project=heavy*', '--project=slow-isolated', '--', '--project=slow'];
  assert.deepEqual(expandTestProjectArgs(args), [
    '--project=!default', '--project=!isolated', '--project=heavy*', '--project=slow-isolated', '--', '--project=slow',
  ]);
  assert.deepEqual(expandTestProjectArgs(['--project']), ['--project']);
});
