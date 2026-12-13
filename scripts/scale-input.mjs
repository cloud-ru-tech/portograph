/**
 * Deterministic scale inputs for the full-pipeline benchmark (`scale-bench.mjs`).
 *
 * The shape exercises the parts of the engine that cost, not just node count:
 *
 * - a **hub** group with many ports, so port order, fans and crossings have real work to do;
 * - a **wide** access group, so placement and the frame have a long set to arrange;
 * - **long transit links** from the sources straight to the sinks, past the hubs and the access group;
 * - optional same-pair multiplicity, so parallel cables form beside the fan.
 *
 * The input is a v3 map without a header (docs/schema-input.md): groups, nodes with `group`, and links between bare node ends. Every count
 * is derived from `nodes`, and no randomness is used: the same options always produce the same YAML, so a benchmark result is reproducible
 * and a failure is investigable.
 *
 * It is plain JavaScript with a sibling `.d.mts`, because both the benchmark script and the TypeScript tests import it.
 */

const pad = (index, total) => String(index).padStart(String(total - 1).length, '0');

/**
 * Two shapes:
 *
 * - `hub` (default): every hub takes `degree` access nodes, sources feed the hubs, each access node feeds a sink, and transits skip ahead.
 * - `chain`: links go cyclically from each group to the next; unequal group sizes still create fans.
 *
 * @param {{ nodes: number, degree?: number, transits?: number, multiplicity?: number,
 *           shape?: 'hub' | 'chain' }} options
 * @returns {{ yaml: string, nodes: number, links: number, groups: number, shape: string }}
 */
export function generateScaleYaml(options) {
  const total = options.nodes;
  if (!Number.isInteger(total) || total < 12) throw new Error('A scale input needs at least 12 nodes');
  const degree = options.degree ?? 24;
  const transits = options.transits ?? Math.max(4, Math.round(total / 25));
  const multiplicity = options.multiplicity ?? 0;
  const shape = options.shape ?? 'hub';
  if (shape !== 'hub' && shape !== 'chain') throw new Error(`Unknown scale shape ${shape}`);
  if (!Number.isInteger(degree) || degree < 1) throw new Error('degree must be a positive integer');

  const sources = Math.max(2, Math.round(total * 0.15));
  const hubs = Math.max(1, Math.round(total * 0.05));
  const sinks = Math.max(2, Math.round(total * 0.15));
  const wide = total - sources - hubs - sinks;
  if (wide < 2) throw new Error('A scale input needs a wide access group');

  const name = (prefix, index, count) => `${prefix}${pad(index, count)}`;
  const lines = [
    'title: Scale input',
    'groups:',
    '  sources: { label: Sources }',
    '  hubs: { label: Hubs }',
    '  access: { label: Access }',
    '  sinks: { label: Sinks }',
    'nodes:',
  ];
  const add = (id, group, cls) => lines.push(`  ${id}: { group: ${group}, class: ${cls} }`);
  for (let i = 0; i < sources; i++) add(name('src', i, sources), 'sources', 'router');
  for (let i = 0; i < hubs; i++) add(name('hub', i, hubs), 'hubs', 'switch');
  for (let i = 0; i < wide; i++) add(name('acc', i, wide), 'access', 'switch');
  for (let i = 0; i < sinks; i++) add(name('snk', i, sinks), 'sinks', 'server');

  const links = [];
  const link = (from, to) => links.push(`  - [${from}, ${to}]`);
  const hubId = (i) => name('hub', i % hubs, hubs);
  const accId = (i) => name('acc', i % wide, wide);
  if (shape === 'hub') {
    for (let i = 0; i < hubs; i++) for (let j = 0; j < degree; j++) link(hubId(i), accId(i * degree + j));
    for (let i = 0; i < hubs; i++) for (let j = 0; j < multiplicity; j++) link(hubId(i), accId(i * degree));
    for (let i = 0; i < sources; i++) link(name('src', i, sources), hubId(i));
    for (let i = 0; i < wide; i++) link(name('acc', i, wide), name('snk', i % sinks, sinks));
  } else {
    for (let i = 0; i < hubs; i++) link(name('src', i % sources, sources), hubId(i));
    for (let i = 0; i < wide; i++) link(hubId(i), accId(i));
    for (let i = 0; i < wide; i++) link(accId(i), name('snk', i % sinks, sinks));
  }
  for (let i = 0; i < transits; i++) link(name('src', i % sources, sources), name('snk', i % sinks, sinks));

  lines.push('links:', ...links);
  return { yaml: `${lines.join('\n')}\n`, nodes: total, links: links.length, groups: 4, shape };
}
