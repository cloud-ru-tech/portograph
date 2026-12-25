#!/usr/bin/env node
/**
 * Generate the four synthetic transport core sheets in goldens/synthetic/ from one wiring.
 * Usage: node scripts/gen-core-map.mjs <compact|expanded> [provider-row]
 * `provider-row` adds the relations that put the providers of both hubs on one row, each above its hub, 16 px
 * provider names that are turned, and a screen size for the check of those names.
 * The sheets hold the same 140 link ids and ends; only the DWDM nodes differ. `compact` has one DWDM node in
 * each hub (2 nodes). `expanded` has one DWDM node for each destination, in one frame for each hub (13 nodes).
 * All names are invented.
 */
import assert from 'node:assert/strict';
import process from 'node:process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SHEETS = {
  compact: 'goldens/synthetic/a-core-map-with-one-dwdm-node-in-each-hub.yaml',
  expanded: 'goldens/synthetic/a-core-map-with-one-dwdm-node-for-each-destination.yaml',
};
export const PROVIDER_ROW_SHEETS = {
  compact: 'goldens/synthetic/a-core-map-keeps-its-providers-on-one-row-with-one-dwdm-node-in-each-hub.yaml',
  expanded: 'goldens/synthetic/a-core-map-keeps-its-providers-on-one-row-with-one-dwdm-node-for-each-destination.yaml',
};

const EXPECTED = {
  compact: [
    '# Expected: two hubs, each with its provider node, two core routers and one DWDM node; seven DC nodes outside.',
    '# Every provider port goes to a router of its own hub. Each DWDM circuit keeps its two segments on two ports.',
  ],
  expanded: [
    '# Expected: two hubs, each with its provider node, two core routers and a DWDM frame of small nodes, one for each',
    '# destination (13 in all); seven DC nodes outside. Each circuit passes through the DWDM node of its destination.',
  ],
};

const ROW_EXPECTED = [
  '# Also: the two provider nodes stand on one row, each above its hub, and no provider name is under 10 px on a',
  '# 2350 x 940 screen.',
];
const ROW_SHEET = 'sheet: { aspect: "5:2", viewport: { width: 2350, height: 940 } }';
const ROW_FIELDS = [
  'classes: { provider: { portLabel: { fontSize: 16, minScreenPx: 10, turn: always } } }',
  'placement:',
  '  - { sameRow: [providers_a, providers_b] }',
  '  - { above: [providers_a, hub_a] }',
  '  - { above: [providers_b, hub_b] }',
];

// Handoff names of each provider node, in port order. A name can repeat.
const BANKS = {
  a: ['Zyrli', 'Quilvexa Lorghenac Transit', 'Zyrli', 'Nymbrail', 'Esvori', 'Fynxul',
    'Veylith Interdomain Exchange', 'Quilvexa Lorghenac Transit', 'Imbrixo', 'Tyrnix'],
  b: ['Imbrixo', 'Nymbrail', 'Veylith Interdomain Exchange', 'Jexru', 'Tyrnix', 'Zyrli',
    'Nymbrail', 'Morvynix Optical Interconnect', 'Ulvixar', 'Esvori', 'Jexru',
    'Wyrhune', 'Fynxul', 'Morvynix Optical Interconnect', 'Zyrli', 'Wyrhune', 'Orylliq'],
};
const HUBS = ['a', 'b'];
// The DCs that each hub reaches over DWDM. 0 is the pair of circuits to the other hub.
const OPTICAL = { a: [1, 2, 3, 4, 5, 6, 0], b: [1, 2, 3, 4, 5, 7] };
const pad = n => String(n).padStart(2, '0');

/** @param {'compact' | 'expanded'} variant @param {{ providerRow?: boolean }} [options] @returns {string} */
export function generateCoreMap(variant, { providerRow = false } = {}) {
  if (!Object.hasOwn(SHEETS, variant)) throw new TypeError('variant must be compact or expanded');
  const split = variant === 'expanded';
  /** @type {Record<string, string>} */ const groups = {};
  /** @type {Record<string, { head: string, ports: { name: string, label?: string }[] }>} */ const nodes = {};
  /** @type {[string, string, string][]} */ const links = [];
  const node = (id, head) => {
    assert(!nodes[id]);
    nodes[id] = { head, ports: [] };
  };
  const port = (owner, name, label) => {
    assert(!nodes[owner].ports.some(p => p.name === name));
    nodes[owner].ports.push({ name, label });
    return `${owner}.${name}`;
  };
  const link = (id, from, to) => links.push([from, to, id]);

  for (const h of HUBS) {
    const hub = `hub_${h}`;
    const H = h.toUpperCase();
    groups[hub] = `{ label: Hub ${H} }`;
    if (split) groups[`site_${h}`] = `{ parent: ${hub}, label: DWDM ${H} }`;
    node(`providers_${h}`, `label: Handoffs ${H}, class: provider, role: external, group: ${hub}`);
    for (const r of [1, 2]) node(h + r, `label: Core ${H}${r}, class: router, role: core, group: ${hub}`);
    if (!split) node(`mux_${h}`, `label: DWDM ${H}, class: dwdm, group: ${hub}`);
    BANKS[h].forEach((label, i) => {
      const id = `h${h}${pad(i + 1)}`;
      link(id, port(`providers_${h}`, id, label), port(h + ((i % 2) + 1), id));
    });
  }
  for (let d = 1; d <= 7; d++) node(`dc${pad(d)}`, `label: DC ${pad(d)}, class: dc, role: access`);

  // 26 circuits: one for each local router to each destination, with two segments on two DWDM ports.
  let serial = 0;
  for (const h of HUBS) for (const d of OPTICAL[h]) {
    const dest = d ? `dc${pad(d)}` : 'hub_b';
    const mux = split ? `mux_${h}_${dest}` : `mux_${h}`;
    if (split) node(mux, `label: ${d ? `To DC ${pad(d)}` : 'To Hub B'}, class: dwdm, group: site_${h}`);
    for (const r of [1, 2]) {
      const c = `c${pad(++serial)}`;
      link(`${c}x`, port(h + r, c), port(mux, `${c}x`));
      link(`${c}y`, port(mux, `${c}y`), port(d ? dest : `b${r}`, c));
    }
  }
  // Invented: eight direct links for each DC (three to each router of one hub, one to each of the other).
  for (let d = 1; d <= 7; d++) for (const h of HUBS) for (const r of [1, 2]) {
    const copies = h === (d % 2 ? 'b' : 'a') ? 3 : 1;
    for (let i = 1; i <= copies; i++) {
      const id = `d${d}${h}${r}${i}`;
      link(id, port(h + r, id), port(`dc${pad(d)}`, id));
    }
  }
  // Invented: two local links for each router pair and one transit link between the hubs.
  [['a1', 'a2'], ['a1', 'a2'], ['b1', 'b2'], ['b1', 'b2'], ['a2', 'b1']].forEach(([a, b], i) => {
    const id = `t${i + 1}`;
    link(id, port(a, id), port(b, id));
  });

  assert.equal(serial, 26);
  assert.equal(links.length, 140);
  assert.equal(new Set(links.map(l => l[2])).size, 140);
  assert.equal(new Set(links.flatMap(([from, to]) => [from, to])).size, 280);

  const lines = [
    ...EXPECTED[variant],
    ...(providerRow ? ROW_EXPECTED : []),
    // The line of the sheets without relations stays byte for byte; the new sheets say what is true now.
    providerRow ? '# The names are invented. The 61 router-to-DC and local links are invented too.'
      : '# The names are invented. The 61 router-to-DC and local links are invented too and will be tuned later.',
    '# Generator: scripts/gen-core-map.mjs',
    `# Parameters: ${providerRow ? `${variant} provider-row` : variant}`,
    'portograph: 3',
    'title: Synthetic transport core',
    providerRow ? ROW_SHEET : 'sheet: { aspect: "5:2" }',
    ...(providerRow ? ROW_FIELDS : []),
    'peers: [[a1, a2], [b1, b2]]',
    'groups:',
    ...Object.entries(groups).map(([id, body]) => `  ${id}: ${body}`),
    'nodes:',
  ];
  for (const [id, { head, ports }] of Object.entries(nodes)) {
    lines.push(`  ${id}:`, ...head.split(', ').map(field => `    ${field}`));
    if (ports.some(p => p.label)) lines.push('    ports:', ...ports.map(p => `      - { name: ${p.name}, label: ${p.label} }`));
    else lines.push(`    ports: [${ports.map(p => p.name).join(', ')}]`);
  }
  lines.push('links:', ...links.map(([from, to, id]) => `  - [${from}, ${to}, { id: ${id} }]`));
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [variant, extra, ...rest] = process.argv.slice(2);
    assert(rest.length === 0 && (extra === undefined || extra === 'provider-row'), 'the option is provider-row');
    process.stdout.write(generateCoreMap(variant, { providerRow: extra !== undefined }));
  } catch (error) {
    process.stderr.write(`${error.message}\nUsage: node scripts/gen-core-map.mjs <compact|expanded> [provider-row]\n`);
    process.exitCode = 2;
  }
}
