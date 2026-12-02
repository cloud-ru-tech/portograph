import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, parseWithDiagnostics, render, serializeLayoutModel } from '../../src/index.js';
import { serializeLayoutSnapshot, type SavedLayout } from '../../src/model/model.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const sheet = `portograph: 2
groups:
  edge: { tier: 0 }
nodes:
  alder: { group: edge }
  birch: { group: edge }
  cedar: { group: edge }
  fir: { group: edge }
`;
const duo = (fields: string): string => `duos:\n  edge-firewalls: { ${fields} }\n`;
const duoNodes = 'nodes: [birch, alder]';
const nodePath = '$.duos.edge-firewalls.nodes';

function expectError(source: string, code: string, path: string): void {
  const result = parseWithDiagnostics(source);
  expect(result.ok).toBe(false);
  expect(result.diagnostics.filter(d => d.severity === 'error')).toEqual([
    expect.objectContaining({ code, path, stage: 'parse', severity: 'error' }),
  ]);
}

describe('parse duos', () => {
  it('stores the left node first and accepts a duo with no label', () => {
    expect(parse(sheet + duo(duoNodes))).toHaveProperty('duos', {
      byId: { 'edge-firewalls': { nodes: ['birch', 'alder'] } }, order: ['edge-firewalls'],
    });
  });

  it('stores entries by id and keeps authored order for integer-like ids', () => {
    const source = `${sheet}duos:\n  10: { ${duoNodes} }\n  2: { nodes: [fir, cedar] }\n`;
    expect(parse(source)).toHaveProperty('duos', {
      byId: { '10': { nodes: ['birch', 'alder'] }, '2': { nodes: ['fir', 'cedar'] } }, order: ['10', '2'],
    });
  });

  it('accepts a label without titleSide or meta', () => {
    expect(parse(sheet + duo(`${duoNodes}, label: ' Edge Firewalls '`))).toHaveProperty(
      'duos.byId.edge-firewalls', { nodes: ['birch', 'alder'], label: ' Edge Firewalls ' },
    );
  });

  it.each(['top', 'bottom'])('accepts a label with titleSide %s and meta', titleSide => {
    expect(parse(sheet + duo(`${duoNodes}, label: Edge Firewalls, titleSide: ${titleSide}, meta: { rack: 2, spare: false }`)))
      .toHaveProperty('duos.byId.edge-firewalls', { nodes: ['birch', 'alder'], label: 'Edge Firewalls', titleSide, meta: { rack: 2, spare: false } });
  });

  it('accepts members of one child row or one canton member', () => {
    const source = sheet + duo(duoNodes);
    const child = source.replace('  edge: { tier: 0 }', '  upper: { tier: 0 }\n  edge: { parent: upper }');
    const canton = source.replace('  edge: { tier: 0 }', '  site: {}\n  edge: { tier: 0, canton: site, shape: row }');
    for (const text of [child, canton]) expect(parse(text)).toHaveProperty('duos.byId.edge-firewalls.nodes', ['birch', 'alder']);
  });

  it('coerces a numeric label with the same warning as a group label', () => {
    const result = parseWithDiagnostics(sheet.replace('tier: 0', 'tier: 0, label: 008') + duo(`${duoNodes}, label: 008`));
    expect(result.ok).toBe(true);
    expect(result).toHaveProperty('document.duos.byId.edge-firewalls.label', '8');
    const [group, entry] = result.diagnostics;
    expect(result.diagnostics).toHaveLength(2);
    expect(group).toMatchObject({ code: 'LABEL_COERCED', path: '$.groups.edge.label', severity: 'warning', stage: 'model' });
    expect(entry).toEqual({ ...group, path: '$.duos.edge-firewalls.label' });
  });

  it.each(["''", "'   '"])('stores no label for %s', value => {
    expect(parse(sheet + duo(`${duoNodes}, label: ${value}`))).toHaveProperty('duos.byId.edge-firewalls', { nodes: ['birch', 'alder'] });
  });

  it('treats an empty map as no duos', () => {
    expect(parse(sheet + 'duos: {}\n')).toEqual(parse(sheet));
  });

  it.each([
    ['', 'missing'], ['nodes: alder', 'not a list'], ['nodes: [alder]', 'one item'],
    ['nodes: [alder, birch, cedar]', 'three items'], ['nodes: [alder, alder]', 'duplicate'],
    ['nodes: [alder, absent]', 'unknown'], ['nodes: [alder, constructor]', 'inherited name'],
    ['nodes: [alder, 2]', 'non-string'],
  ])('gives DUO_NODES for %s (%s)', fields => expectError(sheet + duo(fields), 'DUO_NODES', nodePath));

  it('gives DUO_MEMBER when a node is in two duos', () => {
    expectError(`${sheet}${duo(duoNodes)}  spare: { nodes: [cedar, birch] }\n`, 'DUO_MEMBER', '$.duos.spare.nodes[1]');
  });

  it('gives DUO_GROUP when nodes are in different groups', () => {
    const source = sheet.replace('  edge: { tier: 0 }', '  edge: { tier: 0 }\n  spare: { tier: 0 }')
      .replace('birch: { group: edge }', 'birch: { group: spare }');
    expectError(source + duo(duoNodes), 'DUO_GROUP', nodePath);
  });

  it.each(['bar', 'grid'])('gives DUO_GROUP for a %s group', shape => {
    expectError(sheet.replace('tier: 0', `tier: 0, shape: ${shape}`) + duo(duoNodes), 'DUO_GROUP', nodePath);
  });

  it('gives DUO_GROUP for a flank', () => {
    const source = sheet.replace('  edge: { tier: 0 }', '  main: { tier: 0 }\n  edge: { align: right, of: main }')
      .replace('fir: { group: edge }', 'fir: { group: main }');
    expectError(source + duo(duoNodes), 'DUO_GROUP', nodePath);
  });

  it.each([
    ['duos: []\n', '$.duos'], ['duos: { edge-firewalls: null }\n', '$.duos.edge-firewalls'],
    [duo(`${duoNodes}, label: false`), '$.duos.edge-firewalls.label'],
    [duo(`${duoNodes}, label: Edge, titleSide: left`), '$.duos.edge-firewalls.titleSide'],
    [duo(`${duoNodes}, label: Edge, meta: []`), '$.duos.edge-firewalls.meta'],
  ])('gives INVALID_TYPE at the invalid entry in %s', (suffix, path) => expectError(sheet + suffix, 'INVALID_TYPE', path));

  it('gives UNKNOWN_KEY at the extra duo key', () => {
    expectError(sheet + duo(`${duoNodes}, extra: true`), 'UNKNOWN_KEY', '$.duos.edge-firewalls.extra');
  });

  it.each([['', 'no label'], [", label: '   '", 'a blank label']])('warns and ignores each title or meta key with %s (%s)', label => {
    const result = parseWithDiagnostics(sheet + duo(`${duoNodes}, titleSide: top, meta: { rack: 2 }${label}`));
    expect(result.ok).toBe(true);
    expect(result).toHaveProperty('document.duos.byId.edge-firewalls', { nodes: ['birch', 'alder'] });
    expect(result.diagnostics).toEqual(['titleSide', 'meta'].map(key => expect.objectContaining({
      code: 'DUO_KEY_UNUSED', path: `$.duos.edge-firewalls.${key}`, stage: 'parse', severity: 'warning',
    })));
  });
});

it.each(['fw-duo', 'fw-duo-reversed'])('%s keeps SVG bytes and layout JSON bytes except the echoed document.duos', async name => {
  const text = readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
  const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
  const authored = await layout(parse(text), options);
  const plain = await layout(parse(text.replace(/^duos:\n {2}edge-firewalls: [^\n]+\n/m, '')), options);
  expect(render(authored)).toBe(render(plain));
  const saved = JSON.parse(serializeLayoutModel(authored)) as SavedLayout;
  expect(saved.document).toHaveProperty('duos.byId.edge-firewalls', { nodes: ['alder', 'birch'], label: 'Edge Firewalls' });
  // The snapshot is the reproducible layout JSON. Remove only the new source key it echoes.
  const snapshot = JSON.parse(serializeLayoutSnapshot(authored)) as Omit<SavedLayout, 'runtime'>;
  Reflect.deleteProperty(snapshot.document, 'duos');
  expect(JSON.stringify(snapshot, null, 2)).toBe(serializeLayoutSnapshot(plain));
});
