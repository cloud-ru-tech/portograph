// Smoke checks of the packaged files, after tsc and scripts/build-bundles.mjs.
//   node --test tests/smoke/bundles.test.mjs
// PORTOGRAPH_DIST picks another output directory (default dist/). Its parent stands for the
// package root: route/fallback.js finds ../../runtime/avoid-worker.mjs there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const root = resolve(import.meta.dirname, '../..');
const dist = resolve(root, process.env.PORTOGRAPH_DIST ?? 'dist');
const pkgRoot = dirname(dist);
const url = file => pathToFileURL(join(dist, file)).href;

const node = await import(url('index.js'));
const cli = await import(url('portograph.js'));
const browser = await import(url('browser.js'));
const cjs = createRequire(import.meta.url)(join(dist, 'index.cjs'));

/** The UMD file in a V8 context with only web-platform globals: no require, module, process or Buffer. */
function umd() {
  const { structuredClone, console, TextEncoder, TextDecoder, URL, queueMicrotask, setTimeout, clearTimeout } = globalThis;
  const context = vm.createContext({ structuredClone, console, TextEncoder, TextDecoder, URL, queueMicrotask, setTimeout, clearTimeout });
  vm.runInContext(readFileSync(join(dist, 'portograph.umd.cjs'), 'utf8'), context, { filename: 'portograph.umd.cjs' });
  return vm.runInContext('globalThis.portograph', context);
}
const global = umd();

const SAMPLE = `title: Smoke network
classes: {big: {title: {fontSize: 16}, portLabel: {fontSize: 14, turn: always}}}
groups: {site: {label: Site}}
nodes:
  edge: {group: site, ports: [p1, p2, spare]}
  core: {group: site, class: big, ports: [a, b]}
  storage: [nic, nic]
links:
  - [edge.p1, core.a]
  - [edge.p2, storage.nic]
  - [core.b, storage.nic#2]
`;

/** One run of the public browser-safe pipeline; plain strings out, so contexts compare by value. */
function pipeline(api) {
  const document = api.parseTopology(SAMPLE);
  const search = api.autoLayout(document);
  const drawing = search.recommended.drawing;
  const saved = api.saveAutoLayout(document, drawing);
  return {
    drawing: JSON.stringify(drawing),
    svg: api.renderAutoSvg(drawing),
    drawio: api.renderAutoDrawio(drawing),
    saved,
    replay: JSON.stringify(api.restoreAutoLayout(document, saved)),
    errors: JSON.stringify(api.evaluate(api.makeNetwork(document), drawing).errors),
  };
}

const reference = pipeline(node);

test('browser ESM, browser UMD, CommonJS and the CLI entry draw what the Node ESM tree draws', () => {
  assert.equal(reference.errors, '[]');
  assert.equal(reference.replay, reference.drawing);
  assert.match(reference.svg, /^<svg/);
  // The document background is on the root; no rect is drawn only to be a background.
  assert.match(reference.svg, /^<svg[^>]* style="background:#eeeff3"/);
  assert.match(reference.drawio, / page="0" [^>]*background="light-dark\(#eeeff3,#1c1c24\)"/);
  for (const [name, api] of [['browser.js', browser], ['portograph.umd.cjs', global], ['index.cjs', cjs], ['portograph.js', cli]]) {
    assert.deepEqual(pipeline(api), reference, name);
  }
});

test('each bundle refuses a meta selection that is not an array, and writes only the selected key', () => {
  const sheet = 'portograph: 3\nnodes:\n  A: {ports: [p1], meta: {zone: z, e: SECRET_e, n: SECRET_n}}\n  B: [p1]\nlinks:\n  - [A.p1, B.p1]\n';
  for (const [name, api] of [['index.js', node], ['browser.js', browser], ['portograph.umd.cjs', global], ['index.cjs', cjs]]) {
    const model = api.layout(api.parse(sheet), { fast: true });
    // The characters of a string must not select the keys z, o, n and e.
    assert.throws(() => api.render(model, { meta: 'zone' }), /as an array of keys/, name);
    const svg = api.render(model, { meta: ['zone'] });
    assert.match(svg, / data-meta-zone="z"/, name);
    assert.doesNotMatch(svg, /SECRET/, name);
    assert.doesNotMatch(api.render(model), /data-meta-/, name);
  }
});

test('a layout saved in a browser replays in Node, and the reverse', () => {
  const document = node.parseTopology(SAMPLE);
  const fromBrowser = global.saveAutoLayout(global.parseTopology(SAMPLE), JSON.parse(reference.drawing));
  assert.equal(JSON.stringify(node.restoreAutoLayout(document, fromBrowser)), reference.drawing);
  assert.equal(JSON.stringify(browser.restoreAutoLayout(browser.parseTopology(SAMPLE), reference.saved)), reference.drawing);
  assert.throws(() => global.restoreAutoLayout(global.parseTopology(SAMPLE), reference.saved.replace(/"x": \d+/, '"x": 99999')), /damaged|different topology/);
});

test('the saved topology digest is the SHA-256 that node:crypto gives', () => {
  const saved = JSON.parse(reference.saved);
  const sortKeys = (_, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v;
  const sha = value => createHash('sha256').update(JSON.stringify(value, sortKeys)).digest('hex');
  assert.equal(saved.topology, sha(node.parseTopology(SAMPLE)));
  assert.equal(saved.geometry, sha(saved.drawing));
});

test('the browser entries have the same exports, and the Node-only ones stay out', () => {
  const names = Object.keys(browser).sort();
  assert.deepEqual(Object.keys(global).sort(), names);
  for (const name of ['autoLayout', 'parseTopology', 'parseInput', 'renderAutoSvg', 'renderAutoDrawio', 'saveAutoLayout', 'restoreAutoLayout']) assert.ok(names.includes(name), name);
  for (const name of ['autoLayoutParallel', 'renderAutoPng', 'renderPng', 'routeLayout', 'main']) assert.ok(!names.includes(name), name);
  for (const name of names) assert.ok(name in node, `${name} is in the browser entry but not in the Node entry`);
});

test('the browser files import nothing', () => {
  for (const file of ['browser.js', 'portograph.umd.cjs']) {
    const text = readFileSync(join(dist, file), 'utf8');
    assert.doesNotMatch(text, /^\s*import\s|\bimport\(\s*["']|\brequire\(\s*["']/m, file);
    assert.doesNotMatch(text, /["']node:|import\.meta\.url|portograf\//, file);
  }
});

test('the CommonJS and CLI entries are the ESM tree, not another copy', () => {
  assert.equal(cjs.autoLayout, node.autoLayout);
  assert.equal(cli.autoLayout, node.autoLayout);
  assert.equal(typeof cli.main, 'function');
  assert.ok(existsSync(join(dist, 'index.d.cts')) && existsSync(join(dist, 'browser.d.ts')) && existsSync(join(dist, 'portograph.d.ts')));
});

test('autoLayoutParallel runs its search workers from dist/auto/search-worker.js', async () => {
  assert.ok(existsSync(join(dist, 'auto', 'search-worker.js')));
  const document = cli.parseTopology(SAMPLE);
  const parallel = await cli.autoLayoutParallel(document);
  assert.equal(JSON.stringify(parallel.recommended.drawing), reference.drawing);
});

test('a hand layout routes an auto link through the libavoid worker', async () => {
  assert.ok(existsSync(join(pkgRoot, 'runtime', 'avoid-worker.mjs')), `no runtime/avoid-worker.mjs beside ${dist}`);
  const input = cli.parseInput('portograf: 1\ngroups: {g: {}}\nnodes:\n  a: {group: g}\n  b: {group: g}\n  c: {group: g}\nlinks:\n  - [a, b]\n  - [a, c]\n');
  const check = cli.checkLayoutText(input, 'layout: 1\nnodes: {a: 1 1, b: 1 2, c: 3 3}\nlinks: {a~b: E W, a~c: auto}\n');
  assert.deepEqual(check.errors, []);
  const routed = await cli.routeLayout(input, check.resolved);
  assert.deepEqual(routed.errors, []);
  assert.equal(routed.routes.links.find(l => l.id === 'a~c').fallback, true);
});

test('no output file names a path outside the package', () => {
  const files = readdirSync(dist, { recursive: true, encoding: 'utf8' }).filter(f => /\.(c|m)?js$/.test(f));
  const specifier = /(?:\bfrom\s*|\bimport\(\s*|\brequire\(\s*|new URL\(\s*)["'](\.{1,2}\/[^"']+)["']/g;
  for (const file of files) {
    for (const [, spec] of readFileSync(join(dist, file), 'utf8').matchAll(specifier)) {
      const target = fileURLToPath(new URL(spec, pathToFileURL(join(dist, file))));
      const inside = relative(pkgRoot, target);
      assert.ok(!inside.startsWith('..') && !inside.startsWith(sep), `${file} names ${spec}, outside the package`);
      assert.ok(existsSync(target), `${file} names ${spec}, which does not exist`);
    }
  }
});

test('each entry draws an edited topology on a saved layout, and names a failure', () => {
  const before = 'portograph: 3\nnodes: {a: [p, q], b: [p]}\nlinks:\n  - [a.p, b.p]\n';
  const after = 'portograph: 3\nnodes: {a: [p, q], b: [p], c: [p]}\nlinks:\n  - [a.p, b.p]\n  - [a.q, c.p]\n';
  const run = api => {
    const document = api.parseTopology(before);
    const drawing = api.autoLayout(document).recommended.drawing;
    const previous = api.saveAutoLayout(document, drawing);
    const result = api.autoLayout(api.parseTopology(after), { previous, incremental: true });
    // Require the order of heights that two old frames do not have: an edit moves no frame past another one.
    const framed = 'portograph: 3\ngroups: {g: {}, h: {}}\nnodes: {a: {group: g}, b: {group: h}}\nlinks:\n  - [a, b]\n', sheet = api.parseTopology(framed);
    const old = api.autoLayout(sheet).recommended.drawing, [g, h] = ['g', 'h'].map(id => old.items.find(item => item.id === id));
    const wish = api.parseTopology(framed + 'placement:\n  - {above: ' + (g.y < h.y ? '[h, g]' : '[g, h]') + '}\n');
    let failure;
    try { api.autoLayout(wish, { previous: api.saveAutoLayout(sheet, old), incremental: true }); } catch (error) { failure = error instanceof api.IncrementalLayoutError && error.code; }
    return { drawing: JSON.stringify(result.recommended.drawing), level: result.incremental.level, failure };
  };
  const expected = run(node);
  assert.equal(expected.level, 1);
  assert.equal(expected.failure, 'INCREMENTAL_FAILED');
  for (const [name, api] of [['browser.js', browser], ['portograph.umd.cjs', global], ['index.cjs', cjs]]) {
    assert.deepEqual(run(api), expected, name);
  }
});
