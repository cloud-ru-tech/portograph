#!/usr/bin/env node
// Package outputs that tsc does not write. Run after `tsc` has written the ESM tree and the
// declarations to dist/.
//
//   dist/browser.js         browser ESM bundle of src/browser.ts, `yaml` included (replaces tsc's file)
//   dist/portograph.umd.cjs the same bundle as UMD; a page gets the global `portograph`
//   dist/portograph.js      Node ESM entry for the CLI: the tsc tree, so the workers resolve beside
//                           their importers (dist/auto/search-worker.js, runtime/avoid-worker.mjs)
//   dist/portograph.d.ts    its declarations
//   dist/index.cjs          CommonJS entry: Node 26 `require()` of the ESM tree
//   dist/index.d.cts        its declarations
//
// tsc writes dist/browser.d.ts from src/browser.ts; this script checks that it exists.
//
// Options (for checks outside dist/): --out <dir> (default dist), --entry <file> (default
// src/browser.ts), --browser-only (skip the Node entries and the tsc-output checks).
import { builtinModules } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'vite';

const root = resolve(import.meta.dirname, '..');
const { values } = parseArgs({ options: { out: { type: 'string' }, entry: { type: 'string' }, 'browser-only': { type: 'boolean' } } });
const out = resolve(root, values.out ?? 'dist');
const entry = resolve(root, values.entry ?? 'src/browser.ts');

// Bare packages that the browser bundle may contain. Everything else outside src/ fails the build.
const BUNDLED = new Set(['yaml']);
// Node-only modules that the browser graph imports but never calls from an exported function. A
// call throws a clear error instead of a resolution failure in the user's bundler.
const STUBS = {
  'node:worker_threads': `const fail = () => { throw new Error('portograph: worker threads need Node; use autoLayout in a browser'); };
export class Worker { constructor() { fail(); } }
export const parentPort = null, workerData = undefined, isMainThread = true;`,
  '@resvg/resvg-js': `export class Resvg { constructor() { throw new Error('portograph: PNG export needs Node; use renderAutoSvg in a browser'); } }`,
};
const builtins = new Set(builtinModules.flatMap(name => [name, 'node:' + name]));
const stubId = id => '\0portograph-stub:' + id;

/** Resolve the browser graph: stubs, `yaml`, and src/ only. */
function browserOnly() {
  return {
    name: 'portograph-browser-only',
    enforce: 'pre',
    resolveId(id, importer) {
      const name = id.startsWith('node:') ? id : builtins.has(id) ? 'node:' + id : id;
      if (name in STUBS) return stubId(name);
      if (builtins.has(name)) this.error(`Node builtin ${id} reached the browser bundle (imported by ${importer ?? 'the entry'})`);
      if (/^[@a-z]/i.test(id) && !id.startsWith('\0')) {
        const pkg = id.startsWith('@') ? id.split('/').slice(0, 2).join('/') : id.split('/')[0];
        if (!BUNDLED.has(pkg)) this.error(`package ${id} reached the browser bundle (imported by ${importer ?? 'the entry'}); only ${[...BUNDLED].join(', ')} may`);
      }
      return null;
    },
    // Vite emits an asset for every `new URL('./x', import.meta.url)`, here the Node search worker.
    // The browser graph runs no worker and loads no file, so the URL base becomes a marker that
    // fails in `new URL` if a call ever reaches it.
    transform: {
      order: 'pre',
      handler(code, id) {
        if (!id.startsWith(root + '/src/') || !code.includes('import.meta.url')) return null;
        return { code: code.replaceAll('import.meta.url', '"portograph:browser-has-no-module-url"'), map: null };
      },
    },
    load(id) {
      if (id.startsWith('\0portograph-stub:')) return STUBS[id.slice('\0portograph-stub:'.length)];
      // A relative import must stay inside the repository: no sibling checkout in the bundle.
      if (!id.startsWith('\0') && !id.startsWith(root + '/') && !/[\\/]node_modules[\\/]/.test(id)) this.error(`module ${id} is outside the package root`);
      return null;
    },
  };
}

await build({
  configFile: false,
  root,
  logLevel: 'warn',
  publicDir: false,
  // `process.env.NODE_ENV` and the like must not reach a page as a free `process` reference.
  define: { 'process.env.NODE_ENV': '"production"' },
  resolve: { conditions: ['browser', 'module', 'import', 'default'], mainFields: ['browser', 'module', 'main'] },
  plugins: [browserOnly()],
  build: {
    outDir: out,
    emptyOutDir: false,
    copyPublicDir: false,
    target: 'es2022',
    minify: false,
    sourcemap: false,
    reportCompressedSize: false,
    // Keep any `new URL(..., import.meta.url)` untouched: the browser graph has no worker or asset.
    assetsInlineLimit: 0,
    lib: {
      entry,
      name: 'portograph',
      formats: ['es', 'umd'],
      fileName: format => (format === 'es' ? 'browser.js' : 'portograph.umd.cjs'),
    },
    rolldownOptions: { output: { exports: 'named' } },
  },
});

// The browser files must name no Node module and no free Node global.
for (const file of ['browser.js', 'portograph.umd.cjs']) {
  const text = readFileSync(resolve(out, file), 'utf8');
  const leaks = [
    [/\bfrom\s*["']node:|\bimport\(\s*["']node:|require\(\s*["']node:/, 'a node: import'],
    [/\brequire\(\s*["'](?!\.)/, 'a require of a package'],
    [/\bimport\.meta\.url\b/, 'import.meta.url'],
    [/(?<![\w.$'"])Buffer\s*\./, 'the Buffer global'],
    [/(?<![\w.$'"])__dirname\b|(?<![\w.$'"])__filename\b/, '__dirname or __filename'],
  ].filter(([pattern]) => pattern.test(text)).map(([, what]) => what);
  if (leaks.length) throw new Error(`dist ${file} has ${leaks.join(', ')}`);
}

if (!values['browser-only']) {
  for (const file of ['index.js', 'index.d.ts', 'cli.js', 'browser.d.ts', 'auto/search-worker.js']) {
    if (!existsSync(resolve(out, file))) throw new Error(`${file} is missing in ${out}; run tsc before scripts/build-bundles.mjs`);
  }
  const files = {
    // The CLI entry re-exports the tsc tree: a bundle would move auto/index.js and break the
    // worker URL `./search-worker.js`, and route/fallback.js finds `../../runtime/avoid-worker.mjs`.
    'portograph.js': `export * from './index.js';\nexport { main } from './cli.js';\n`,
    'portograph.d.ts': `export * from './index.js';\nexport { main } from './cli.js';\n`,
    // Node 26 loads ES modules through require(); one copy of the code for both module systems.
    'index.cjs': `'use strict';\nmodule.exports = require('./index.js');\n`,
    'index.d.cts': `export * from './index.js';\n`,
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(resolve(out, name), text);
}
console.log(`build-bundles: wrote ${values['browser-only'] ? 'browser.js, portograph.umd.cjs' : 'browser.js, portograph.umd.cjs, portograph.js, portograph.d.ts, index.cjs, index.d.cts'} to ${out}`);
