import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeNetwork } from '../src/auto/network.js';
import { evaluate } from '../src/auto/evaluate.js';
import { autoLayout, renderAutoDrawio } from '../src/auto/index.js';
import { convertV2 } from '../src/convert.js';
import { migrate, migrateWithDiagnostics, parse, ParseError, parseWithDiagnostics } from '../src/input.js';
import { parseInput, parseTopology } from '../src/parse.js';
import { stringifyInput } from '../src/serialize.js';

const ROOT = resolve(import.meta.dirname, '..');
const readRepo = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');

describe('src/input.ts public API and version headers', () => {
  it('accepts portograph: 3, headerless topology, portograf: 1, and portograph: 2', () => {
    const v3 = `portograph: 3
title: Site A
groups: {core: {role: core}}
nodes: {r1: {group: core, ports: [eth0]}}
links: [[r1.eth0, r1.eth0]]
`;
    const headerless = `nodes: {r1: [eth0], r2: [eth0]}
links: [[r1.eth0, r2.eth0]]
`;
    const v1 = `portograf: 1
groups: {core: {}}
nodes: {r1: {group: core, ports: [eth0]}}
`;
    const v2 = `portograph: 2
groups: {core: {tier: 0}}
nodes: {r1: {group: core, ports: [eth0]}}
`;

    for (const text of [v3, headerless, v1]) {
      const res = parseWithDiagnostics(text);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.document.portograf).toBe(1);
        expect(res.diagnostics).toEqual([]);
      }
      expect(parse(text).portograf).toBe(1);
      expect(parseTopology(text).portograf).toBe(1);
    }

    // parseInput accepts both portograph: 3 and portograf: 1, and keeps internal portograf: 1
    expect(parseInput(v3).portograf).toBe(1);
    expect(parseInput(v1).portograf).toBe(1);
    expect(() => parseInput(headerless)).toThrow();

    // v2 converts with warnings (with YAML line/column)
    const v2Res = parseWithDiagnostics(v2);
    expect(v2Res.ok).toBe(true);
    if (v2Res.ok) {
      expect(v2Res.document.portograf).toBe(1);
      expect(v2Res.document.groups.core?.role).toBe('core');
      const tierWarning = v2Res.diagnostics.find(d => d.path === '$.groups.core.tier');
      expect(tierWarning).toMatchObject({ code: 'V2_FIELD_DROPPED', severity: 'warning', line: 2 });
      expect(tierWarning?.column).toBeGreaterThan(0);
    }
    expect(parseTopology(v2).groups.core?.role).toBe('core');
  });

  it('rejects conflicting or unsupported version headers with line and column', () => {
    const conflict = parseWithDiagnostics('portograph: 3\nportograf: 1\nnodes: {}\n');
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.diagnostics[0]).toMatchObject({ code: 'VERSION_CONFLICT', path: '$.portograf', severity: 'error', line: 2, column: 1 });
    }

    const badV4 = parseWithDiagnostics('portograph: 4\nnodes: {}\n');
    expect(badV4.ok).toBe(false);
    if (!badV4.ok) {
      expect(badV4.diagnostics[0]).toMatchObject({ code: 'UNSUPPORTED_VERSION', path: '$.portograph', severity: 'error', line: 1, column: 1 });
    }

    const badYaml = parseWithDiagnostics('nodes:\n  a: [1, 2\n');
    expect(badYaml.ok).toBe(false);
    if (!badYaml.ok) {
      expect(badYaml.diagnostics[0]).toMatchObject({ code: 'INVALID_YAML', path: '$', severity: 'error' });
      expect(badYaml.diagnostics[0]?.line).toBeGreaterThanOrEqual(1);
    }

    expect(() => parse('portograph: 4\nnodes: {}\n')).toThrow(ParseError);
  });

  it('rejects legacy diagram: in parse and migrates it to portograph: 3 in migrate', () => {
    const legacy = readRepo('test/fixtures/migration/legacy.yaml');
    const parsed = parseWithDiagnostics(legacy);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.diagnostics[0]).toMatchObject({ code: 'LEGACY_DIAGRAM', path: '$.diagram', severity: 'error', line: 1, column: 1 });
    }

    const migrated = migrateWithDiagnostics(legacy);
    expect(migrated.ok).toBe(true);
    if (migrated.ok) {
      expect(migrated.yaml).toMatch(/^portograph: 3\n/);
      // Exact d3-fd per-name interface wiring preserved:
      // hub-a.uplink#1 -> peer-1.eth#1, hub-a.mgmt#1 -> peer-mgmt.oob#1, hub-a.uplink#2 -> peer-2.eth#1
      const doc = parseInput(migrated.yaml);
      expect(doc.groups).toEqual({ core: { label: 'Core' }, peers: { label: 'Peers' } });
      expect(doc.links).toEqual([
        { from: { node: 'hub-a', port: 'uplink', ordinal: 1 }, to: { node: 'peer-1', port: 'eth', ordinal: 1 } },
        { from: { node: 'hub-a', port: 'mgmt', ordinal: 1 }, to: { node: 'peer-mgmt', port: 'oob', ordinal: 1 } },
        { from: { node: 'hub-a', port: 'uplink', ordinal: 2 }, to: { node: 'peer-2', port: 'eth', ordinal: 1 } },
      ]);
      expect(doc.css).toContain('.main-node .node-name');
      // Preserved CSS emits no warning; dropped port side warning still surfaces
      expect(migrated.diagnostics.some(d => d.path.startsWith('$.css'))).toBe(false);
      expect(migrated.diagnostics.some(d => d.severity === 'warning' && d.path.includes('.side'))).toBe(true);
    }

    expect(migrate(legacy)).toMatch(/^portograph: 3\n/);
  });

  it('reports legacy migration errors and ignored keys with YAML line and column', () => {
    const broken = `diagram:
  extraTop: true
  locations:
    - id: core
      customLoc: 1
  nodes:
    - id: r1
      location: core
      interfaces:
        - name: eth0
  links:
    - source: r1 eth0
      target: r1 eth0
`;
    const res = migrateWithDiagnostics(broken);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.diagnostics.some(d => d.code === 'MIGRATION_IGNORED' && d.path === '$.diagram.extraTop' && d.line === 2)).toBe(true);
      expect(res.diagnostics.some(d => d.code === 'MIGRATION_INTERFACE_EXHAUSTED' && d.path === '$.diagram.links[0].target' && d.line === 13)).toBe(true);
    }
    expect(() => migrate(broken)).toThrow(ParseError);
  });

  it('preserves root css in v2/v3/serialize, imports compatible dash classes, and emits no css warnings', () => {
    const v2 = `portograph: 2
css: |
  .link-line.backup { stroke-dasharray: 6 4; }
  .node-body.router { fill: #fde68a; }
groups: {g: {tier: 0}}
nodes: {a: {group: g}, b: {group: g}}
links: [[a, b, {class: backup}]]
`;
    const res = parseWithDiagnostics(v2);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.document.css).toBe('.link-line.backup { stroke-dasharray: 6 4; }\n.node-body.router { fill: #fde68a; }\n');
    expect(res.document.classes).toEqual({ backup: { line: 'long-dashed' } });
    expect(res.diagnostics.some(d => d.path.startsWith('$.css'))).toBe(false);

    // Round-trip through v3 migrate and stringifyInput
    const v3Yaml = migrate(v2);
    expect(v3Yaml).toContain('css:');
    expect(parseInput(v3Yaml)).toEqual(res.document);
    expect(parseTopology(stringifyInput(res.document))).toEqual(res.document);

    // Public author CSS fixture preserves full multiline CSS with zero $.css warnings
    const authorCss = parseWithDiagnostics(readRepo('goldens/synthetic/drawio-author-css.yaml'));
    expect(authorCss.ok).toBe(true);
    if (authorCss.ok) {
      expect(authorCss.document.css).toContain('.node-body.router { fill: #fde68a; }');
      expect(authorCss.diagnostics.some(d => d.path.startsWith('$.css'))).toBe(false);
      expect(parseInput(stringifyInput(authorCss.document))).toEqual(authorCss.document);
    }

    // Non-string css is rejected in both v2 and v3
    for (const bad of ['portograph: 3\ncss: 123\ngroups: {g: {}}\nnodes: {}\n', 'portograph: 2\ncss: {a: 1}\ngroups: {g: {}}\nnodes: {}\n']) {
      const r = parseWithDiagnostics(bad);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.diagnostics[0]).toMatchObject({ code: 'INVALID_TYPE', path: '$.css', severity: 'error' });
    }
  });

  it('migrates v2, portograf: 1, and headerless topologies to canonical portograph: 3', () => {
    const fromV2 = migrate(readRepo('test/fixtures/migration/example-v2.yaml'));
    expect(fromV2).toMatch(/^portograph: 3\n/);
    expect(parseInput(fromV2)).toEqual(parse(readRepo('test/fixtures/migration/example-v2.yaml')));

    const fromV1 = migrate('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}}\n');
    expect(fromV1).toMatch(/^portograph: 3\n/);
    expect(parseInput(fromV1).groups).toEqual({ g: {} });

    const fromHeaderless = migrate('nodes: {sw: [eth0], host: {}}\nlinks: [[sw.eth0, host]]\n');
    expect(fromHeaderless).toMatch(/^portograph: 3\n/);
    expect(parseTopology(fromHeaderless).nodes.sw?.ports).toEqual([{ name: 'eth0' }]);
  });
});

describe('metadata preservation and schema-1 key validation', () => {
  it('preserves user meta on doc, group, node, port, duo, and link across v2, v3, and serialize round-trips', () => {
    const v2 = readRepo('goldens/synthetic/drawio-binding-metadata.yaml');
    const converted = parseWithDiagnostics(v2);
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    const { document } = converted;
    expect(document.meta).toEqual({ datasource: 'prometheus', site: 'lab' });
    expect(document.nodes.router?.meta).toEqual({ host: 'router', job: 'node-router', instance: 'router:9100' });
    expect(document.nodes.router?.ports[0]?.meta).toEqual({ device: 'eth0' });
    expect(document.nodes.router?.ports[1]?.meta).toEqual({ device: 'eth1.10' });
    expect(document.links[0]?.meta).toEqual({ capacity: 1e10 });
    expect(document.links[1]?.meta).toEqual({ capacity: 1e9, kind: 'access' });

    const groupMeta = parse(readRepo('goldens/synthetic/drawio-group-meta.yaml'));
    expect(Object.values(groupMeta.groups).some(g => g.meta !== undefined)).toBe(true);

    // Round-trip through v3 YAML and portograf: 1 YAML
    const v3Yaml = migrate(v2);
    expect(parseInput(v3Yaml)).toEqual(document);
    expect(parseTopology(stringifyInput(document))).toEqual(document);
  });

  it.each([
    ['pg-prefix', 'meta: {pg-kind: node}', 'RESERVED_META_KEY', '$.meta.pg-kind'],
    ['pg-prefix uppercase', 'meta: {PG-ID: x}', 'RESERVED_META_KEY', '$.meta.PG-ID'],
    ['id reserved', 'meta: {id: x}', 'RESERVED_META_KEY', '$.meta.id'],
    ['label reserved', 'meta: {Label: x}', 'RESERVED_META_KEY', '$.meta.Label'],
    ['placeholders reserved', 'meta: {placeholders: "1"}', 'RESERVED_META_KEY', '$.meta.placeholders'],
    ['xml reserved', 'meta: {xmlLang: en}', 'RESERVED_META_KEY', '$.meta.xmlLang'],
    ['bad key syntax', 'meta: {"1bad": x}', 'BAD_META_KEY', '$.meta.1bad'],
    ['nested object value', 'meta: {nested: {a: 1}}', 'INVALID_TYPE', '$.meta.nested'],
    ['null value', 'meta: {empty: null}', 'INVALID_TYPE', '$.meta.empty'],
  ])('rejects invalid meta (%s) in v3 and v2', (_name, metaLine, code, path) => {
    const v3 = `portograph: 3\n${metaLine}\ngroups: {g: {}}\nnodes: {a: {group: g}}\n`;
    const r3 = parseWithDiagnostics(v3);
    expect(r3.ok).toBe(false);
    if (!r3.ok) expect(r3.diagnostics[0]).toMatchObject({ code, path, severity: 'error', line: 2 });

    const v2 = `portograph: 2\n${metaLine}\ngroups: {g: {tier: 0}}\nnodes: {a: {group: g}}\n`;
    const r2 = parseWithDiagnostics(v2);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.diagnostics[0]).toMatchObject({ code, path, severity: 'error', line: 2 });
  });
});

describe('duos and titleSide preservation', () => {
  it('preserves v2 duos with label, titleSide, and meta and maps them to peers', () => {
    const src = readRepo('goldens/synthetic/drawio-duo-title.yaml');
    const res = parseWithDiagnostics(src);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.document.duos).toEqual({
      grove: { nodes: ['beech', 'birch'], label: 'Beech & Birch', titleSide: 'top', meta: { area: 'pine & oak' } },
    });
    expect(res.document.peers).toEqual([['beech', 'birch']]);
    expect(res.diagnostics.some(d => d.path === '$.duos.grove.titleSide')).toBe(false);

    // Round-trip through v3 migrate and portograf: 1 serialize without duplicating peers
    const v3 = migrate(src);
    expect(v3).toContain('duos:');
    expect(v3).toContain('titleSide: top');
    expect(parseInput(v3)).toEqual(res.document);
    expect(parseTopology(stringifyInput(res.document))).toEqual(res.document);
  });

  it('preserves group and duo titleSide (top|bottom only) across v2, v3, and serialize', () => {
    const cantonBottom = parseWithDiagnostics(readRepo('goldens/synthetic/a-canton-authors-a-bottom-title.yaml'));
    expect(cantonBottom.ok).toBe(true);
    if (cantonBottom.ok) {
      expect(Object.values(cantonBottom.document.groups).some(g => g.titleSide === 'bottom')).toBe(true);
      expect(cantonBottom.diagnostics.some(d => d.path.endsWith('.titleSide'))).toBe(false);
      expect(parseInput(stringifyInput(cantonBottom.document))).toEqual(cantonBottom.document);
    }

    const v3 = parse(`portograph: 3
groups:
  g1: {label: Top, titleSide: top}
  g2: {label: Bottom, titleSide: bottom}
nodes: {a: {group: g1}, b: {group: g1}, c: {group: g2}}
duos:
  d1: {nodes: [a, b], label: Pair, titleSide: bottom}
`);
    expect(v3.groups.g1?.titleSide).toBe('top');
    expect(v3.groups.g2?.titleSide).toBe('bottom');
    expect(v3.duos?.d1?.titleSide).toBe('bottom');
    expect(parseInput(stringifyInput(v3))).toEqual(v3);

    for (const invalid of ['left', 'right', 'auto', 'middle', 1]) {
      const badGroupV3 = parseWithDiagnostics(`portograph: 3\ngroups: {g: {titleSide: ${invalid}}}\nnodes: {}\n`);
      expect(badGroupV3.ok).toBe(false);
      if (!badGroupV3.ok) expect(badGroupV3.diagnostics[0]).toMatchObject({ code: 'INVALID_TYPE', path: '$.groups.g.titleSide' });

      const badGroupV2 = parseWithDiagnostics(`portograph: 2\ngroups: {g: {tier: 0, titleSide: ${invalid}}}\nnodes: {}\n`);
      expect(badGroupV2.ok).toBe(false);
      if (!badGroupV2.ok) expect(badGroupV2.diagnostics[0]).toMatchObject({ code: 'INVALID_TYPE', path: '$.groups.g.titleSide' });

      const badDuoV3 = parseWithDiagnostics(`portograph: 3\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nduos: {d: {nodes: [a, b], titleSide: ${invalid}}}\n`);
      expect(badDuoV3.ok).toBe(false);
      if (!badDuoV3.ok) expect(badDuoV3.diagnostics[0]).toMatchObject({ code: 'INVALID_TYPE', path: '$.duos.d.titleSide' });

      const badDuoV2 = parseWithDiagnostics(`portograph: 2\ngroups: {g: {tier: 0}}\nnodes: {a: {group: g}, b: {group: g}}\nduos: {d: {nodes: [a, b], titleSide: ${invalid}}}\n`);
      expect(badDuoV2.ok).toBe(false);
      if (!badDuoV2.ok) expect(badDuoV2.diagnostics[0]).toMatchObject({ code: 'INVALID_TYPE', path: '$.duos.d.titleSide' });
    }
  });

  it('deduplicates peers when v3 specifies both duos and reversed peers', () => {
    const doc = parse(`portograph: 3
groups: {g: {}}
nodes: {a: {group: g}, b: {group: g}}
duos:
  pair: {nodes: [a, b], label: HA, meta: {rack: r1}}
peers: [[b, a]]
`);
    expect(doc.duos).toEqual({ pair: { nodes: ['a', 'b'], label: 'HA', meta: { rack: 'r1' } } });
    expect(doc.peers).toEqual([['b', 'a']]);
    expect(parseInput(stringifyInput(doc))).toEqual(doc);
  });
});

describe('numeric labels, empty labels, and ID collisions', () => {
  it('coerces numeric labels with LABEL_COERCED warnings on v2 and v3', () => {
    const v2 = readRepo('goldens/synthetic/a-number-label-is-read-as-text.yaml');
    const res = parseWithDiagnostics(v2);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.document.groups.edge?.label).toBe('8');
    expect(res.document.groups.core?.label).toBe('008');
    expect(res.document.nodes.a?.label).toBe('7');
    expect(res.document.links[0]?.label).toBe('9');
    expect(res.document.links[1]?.label).toBe('10');
    const coerced = res.diagnostics.filter(d => d.code === 'LABEL_COERCED');
    expect(coerced.map(d => d.path)).toEqual([
      '$.groups.edge.label',
      '$.nodes.a.label',
      '$.links[0][2].label',
      '$.links[1].label',
    ]);
    for (const w of coerced) expect(w.line).toBeGreaterThan(0);

    const v3 = parseWithDiagnostics(`portograph: 3
groups: {g: {label: 42}}
nodes: {a: {group: g, label: 100, ports: [{name: p, label: 80}]}}
links: [[a.p, a.p, {label: 10}]]
`);
    expect(v3.ok).toBe(true);
    if (v3.ok) {
      expect(v3.document.groups.g?.label).toBe('42');
      expect(v3.document.nodes.a?.label).toBe('100');
      expect(v3.document.nodes.a?.ports[0]?.label).toBe('80');
      expect(v3.document.links[0]?.label).toBe('10');
      expect(v3.diagnostics.filter(d => d.code === 'LABEL_COERCED')).toHaveLength(4);
    }
  });

  it('preserves explicit empty labels in makeNetwork and autoLayout without falling back to raw IDs', () => {
    const doc = parse(readRepo('goldens/real/small-office.yaml'));
    expect(doc.groups['edge-a']?.label).toBe('');
    expect(doc.groups['edge-b']?.label).toBe('');
    const net = makeNetwork(doc);
    expect(net.items.find(i => i.id === 'edge-a')?.title.text).toBe('');
    expect(net.items.find(i => i.id === 'edge-b')?.title.text).toBe('');

    const sip = parse(readRepo('goldens/m1-sip-edge.yaml'));
    const sipNet = makeNetwork(sip);
    for (const id of ['provider-1', 'provider-2', 'RR-01', 'RR-02']) {
      expect(sipNet.items.find(i => i.id === id)?.title.text).toBe('');
    }

    // Blank captions must still produce valid geometry through autoLayout + evaluate
    const mini = parse(`portograph: 3
groups: {g1: {label: ""}, g2: {label: "  "}}
nodes: {a: {group: g1, label: ""}, b: {group: g2, label: ""}}
links: [[a, b]]
`);
    const miniNet = makeNetwork(mini);
    expect(miniNet.items.every(i => i.title.text === '' && i.title.w > 0 && i.title.h > 0)).toBe(true);
    const { drawing } = autoLayout(mini, { fast: true }).recommended;
    expect(evaluate(miniNet, drawing).errors).toEqual([]);
  });

  it('preserves v2 link IDs overlapping with node or group IDs regardless of link order', () => {
    const makeYaml = (reverseLinks: boolean) => {
      const links = [
        '  - [a, b, {id: a}]',
        '  - [a, b, {id: g}]',
      ];
      if (reverseLinks) links.reverse();
      return `portograph: 2\ngroups: {g: {tier: 0}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks:\n${links.join('\n')}\n`;
    };
    const forward = parseWithDiagnostics(makeYaml(false));
    const backward = parseWithDiagnostics(makeYaml(true));
    expect(forward.ok).toBe(true);
    expect(backward.ok).toBe(true);
    if (!forward.ok || !backward.ok) return;
    expect(forward.document.links.map(l => l.id)).toEqual(['a', 'g']);
    expect(backward.document.links.map(l => l.id)).toEqual(['g', 'a']);
    const migrated = parse(migrate(makeYaml(false)));
    expect(migrated).toEqual(forward.document);
    const xml = renderAutoDrawio(autoLayout(migrated).recommended.drawing);
    for(const id of ['pg-node~a','pg-link~a','pg-group~g','pg-link~g']) expect(xml).toContain('id="'+id+'"');
  });

  it('keeps v2 wildcard wiring independent of link order with meta and numeric labels (R3)', () => {
    const makeYaml = (reverseLinks: boolean) => {
      const links = [
        '  - [a.*, b, {label: 010, meta: {role: primary, speed: 10}}]',
        '  - [a.*, b, {label: 020, meta: {speed: 10, role: secondary}}]',
      ];
      if (reverseLinks) links.reverse();
      return `portograph: 2\ngroups: {g: {tier: 0}}\nnodes: {a: {group: g, ports: [p, q]}, b: {group: g}}\nlinks:\n${links.join('\n')}\n`;
    };
    const forward = parse(makeYaml(false));
    const backward = parse(makeYaml(true));
    expect(forward.links).toEqual([...backward.links].reverse());
  });

  it('preserves numeric duo ID declaration order through serialize round-trips', () => {
    const doc = parse(`portograph: 3
groups: {g: {}}
nodes: {a: {group: g}, b: {group: g}, c: {group: g}, d: {group: g}}
duos:
  "10": {nodes: [a, b], label: Pair 10}
  "2": {nodes: [c, d], label: Pair 2}
`);
    const text = stringifyInput(doc, { header: 'portograph' });
    expect(text).toContain('  "10": {nodes: [a, b], label: Pair 10}\n  "2": {nodes: [c, d], label: Pair 2}');
    expect(parseInput(text)).toEqual(doc);
  });
});

describe('public v2 fixture corpus compatibility', () => {
  const dirs = ['docs/assets', 'goldens/real', 'goldens/fabric', 'goldens/bgplab'];
  const publicFiles = [
    'goldens/m1-sip-edge.yaml',
    'test/fixtures/migration/expected-v2.yaml',
    'test/fixtures/drawio/face-left.yaml',
    ...dirs.flatMap(dir => readdirSync(join(ROOT, dir)).filter(f => /\.ya?ml$/i.test(f)).sort().map(f => join(dir, f))),
  ];

  it('parses, migrates to v3, round-trips, and builds networks for all public real/fabric/bgplab/example v2 maps', () => {
    expect(publicFiles.length).toBeGreaterThanOrEqual(50);
    for (const rel of publicFiles) {
      const text = readRepo(rel);
      const parsed = parseWithDiagnostics(text);
      expect(parsed.ok, `${rel} failed parseWithDiagnostics`).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.document.portograf).toBe(1);

      const migrated = migrateWithDiagnostics(text);
      expect(migrated.ok, `${rel} failed migrateWithDiagnostics`).toBe(true);
      if (!migrated.ok) continue;
      expect(migrated.yaml, `${rel} should emit portograph: 3`).toMatch(/^portograph: 3\n/);
      expect(parseInput(migrated.yaml), `${rel} v3 round-trip mismatch`).toEqual(parsed.document);
      expect(parseTopology(text), `${rel} parseTopology mismatch`).toEqual(parsed.document);

      const net = makeNetwork(parsed.document);
      expect(net.items.length, `${rel} network items`).toBeGreaterThan(0);
    }
  });

  it('round-trips public synthetic topologies and converts v2 fixtures with duos, meta, and numeric labels', () => {
    const dir = join(ROOT, 'goldens/synthetic');
    const files = readdirSync(dir).filter(f => f.endsWith('.yaml') && f !== 'stage-inputs.yaml').sort();
    expect(files.length).toBeGreaterThan(200);
    let convertedCount = 0;
    let duosCount = 0;
    let metaCount = 0;
    for (const file of files) {
      const text = readFileSync(join(dir, file), 'utf8');
      const res = parseWithDiagnostics(text);
      expect(res.ok, `goldens/synthetic/${file}: ${!res.ok ? JSON.stringify(res.diagnostics) : ''}`).toBe(true);
      if (!res.ok) continue;
      convertedCount++;
      if (res.document.duos) duosCount++;
      if (res.document.meta || Object.values(res.document.groups).some(g => g.meta) || Object.values(res.document.nodes).some(n => n.meta || n.ports.some(p => p.meta)) || res.document.links.some(l => l.meta)) {
        metaCount++;
      }
      // Verify convertV2 agrees with parseWithDiagnostics and round-trips through stringifyInput.
      // Only a sheet with the v2 header has a v2 form to convert. A v3 sheet must still parse and round-trip.
      if (/^portograph:\s*2\s*(#.*)?$/m.test(text)) {
        const direct = convertV2(text);
        expect(direct.document).toEqual(res.document);
      }
      const yaml = stringifyInput(res.document);
      expect(yaml, file).toMatch(/^portograph: 3\n/);
      expect(parseTopology(yaml), file).toEqual(res.document);
      // Automatic topologies may have root nodes. Hand layouts require a group on every node.
      if (Object.values(res.document.nodes).some(node => node.group === '')) {
        expect(() => parseInput(yaml), file).toThrow(expect.objectContaining({
          code: 'INVALID_TYPE', path: expect.stringMatching(/^\$\.nodes\..+\.group$/),
        }));
      } else {
        expect(parseInput(yaml), file).toEqual(res.document);
      }
    }
    expect(convertedCount).toBe(files.length);
    expect(duosCount).toBeGreaterThan(0);
    expect(metaCount).toBeGreaterThan(0);
  });
});
