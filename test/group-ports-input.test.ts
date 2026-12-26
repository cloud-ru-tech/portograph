import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import * as pg from '../src/index.js';
import { topologyDigest, topologyMismatch } from '../src/auto/topology.js';

const { autoLayout, autoLayoutParallel, convertV2, linkIds, parseInput, parseWithDiagnostics, stringifyInput } = pg;
const source = readFileSync(new URL('./fixtures/group-ports/named-frame-ends.yaml', import.meta.url), 'utf8');
const header = `portograph: 3
groups: {core: {ports: [uplink]}}
nodes: {leaf: {group: core}, twig: {group: core}}
duos: {pair: {nodes: [leaf, twig]}}
`;
const handLayout = 'layout: 1\nnodes: {leaf: "1 1", twig: "1 2"}\nlinks: {}\n';

describe('named group ports in the input', () => {
  it('round-trips both endpoint forms and the full port declaration without losing occurrences', () => {
    const doc = parseInput(source);
    expect(doc.groups.core?.ports).toEqual([
      { name: 'uplink' },
      { name: 'idle' },
      { name: 'uplink', label: 'Transit', class: 'boundary', meta: { channel: 2, spare: false, note: 'lab' } },
    ]);
    expect(doc.links[0]?.to).toEqual({ group: 'core', port: 'uplink', ordinal: 1 });
    expect(doc.links[1]?.from).toEqual({ group: 'core', port: 'uplink', ordinal: 2 });
    expect(doc.links[2]?.from).toEqual(doc.links[1]?.from);
    expect(doc.links[4]?.from).toEqual(doc.links[4]?.to);
    expect(doc.links[5]?.to).toEqual({ group: 'core' });
    expect(linkIds(doc)).toEqual([
      'outside', 'inside', 'core.uplink#2~leaf.lan', 'core.uplink#2~leaf.lan@2', 'core.uplink~core.uplink', 'leaf~core',
    ]);
    const yaml = stringifyInput(doc);
    expect(yaml).toContain('[core.uplink#2, leaf.lan]');
    expect(yaml).toContain('ports: [uplink, idle,');
    expect(parseInput(yaml)).toEqual(doc);
    expect(parseInput(stringifyInput(doc, { header: 'portograf' }))).toEqual(doc);
  });

  it('omits empty group ports in the parsed document and the writer', () => {
    const absent = parseInput(header.replace('{ports: [uplink]}', '{}'));
    const empty = parseInput(header.replace('[uplink]', '[]'));
    expect(empty).toStrictEqual(absent);
    expect(topologyDigest(empty)).toBe(topologyDigest(absent));
    const direct = { ...absent, groups: { core: { ports: [] } } };
    expect(stringifyInput(direct)).toBe(stringifyInput(absent));
    expect(topologyDigest(direct)).toBe(topologyDigest(absent));
  });

  it('reports the path of a changed group port without printing authored content', () => {
    const before = parseInput(source);
    const after = parseInput(source.replace('label: Transit', 'label: Transfer'));
    expect(topologyDigest(after)).not.toBe(topologyDigest(before));
    expect(topologyMismatch(before, after).message).toContain('$.groups.core.ports[2].label differs');
  });

  it.each([
    ['unknown port', 'core.missing', 'UNKNOWN_REFERENCE', '$.links[0].from'],
    ['unknown ordinal', 'core.uplink#2', 'UNKNOWN_REFERENCE', '$.links[0].from'],
    ['mixed owners', '{group: core, node: leaf, port: uplink}', 'BAD_ENDPOINT', '$.links[0].from'],
    ['wildcard', 'core.*', 'BAD_IDENTIFIER', '$.links[0].from.port'],
    ['duo as a bare end', 'pair', 'UNKNOWN_REFERENCE', '$.links[0].from'],
    ['duo as a named end', 'pair.uplink', 'UNKNOWN_REFERENCE', '$.links[0].from'],
    ['duo as a group', '{group: pair, port: uplink}', 'UNKNOWN_REFERENCE', '$.links[0].from.group'],
    ['ordinal without port', '{group: core, ordinal: 2}', 'BAD_ENDPOINT', '$.links[0].from.ordinal'],
    ['zero ordinal', '{group: core, port: uplink, ordinal: 0}', 'BAD_ENDPOINT', '$.links[0].from.ordinal'],
  ])('reports the code and path for %s', (_name, from, code, path) => {
    expect(parseWithDiagnostics(header + `links: [[${from}, leaf]]\n`)).toMatchObject({
      ok: false, diagnostics: [{ code, path }],
    });
  });

  it('refuses a named end on a group without any declared ports', () => {
    const yaml = 'groups: {core: {}}\nnodes: {}\nlinks: [[core.uplink, core]]\n';
    expect(parseWithDiagnostics(yaml)).toMatchObject({
      ok: false, diagnostics: [{ code: 'UNKNOWN_REFERENCE', path: '$.links[0].from' }],
    });
  });

  it.each(['portograf: 1', 'portograph: 2', 'portograph: 3'])('keeps the bare group error location in %s', version => {
    const yaml = `${version}\ngroups: {core: {}}\nnodes: {leaf: {group: core}}\nlinks: [{from: {group: absent}, to: leaf}]\n`;
    expect(parseWithDiagnostics(yaml)).toMatchObject({
      ok: false, diagnostics: [{ code: 'UNKNOWN_REFERENCE', path: '$.links[0].from', line: 4, column: 10 }],
    });
  });

  it('applies the same validation to group and node port maps', () => {
    expect(parseWithDiagnostics(header.replace('[uplink]', '[{name: uplink, side: N}]'))).toMatchObject({
      ok: false, diagnostics: [{ code: 'UNKNOWN_KEY', path: '$.groups.core.ports[0].side' }],
    });
  });

  it.each([
    ['core.uplink', 'UNKNOWN_REFERENCE', '$.links[0].from'],
    ['{group: core, port: uplink}', 'BAD_ENDPOINT', '$.links[0].from'],
  ])('keeps %s out of the v2 endpoint grammar', (from, code, path) => {
    const v2 = header.replace('portograph: 3', 'portograph: 2') + `links: [[${from}, leaf]]\n`;
    expect(() => convertV2(v2)).toThrow(expect.objectContaining({ code, path }));
  });

  it.each([
    ['an idle group port', header, '$.groups.core.ports'],
    ['an attached group port', source, '$.groups.core.ports'],
  ])('stops automatic layout and reports missing hand slots with %s', async (_name, text, path) => {
    const doc = parseInput(text);
    const message = 'Layout does not support group ports yet';
    const autoError = expect.objectContaining({ code: 'GROUP_PORTS_UNSUPPORTED', path, message: expect.stringContaining(message) });
    expect(() => autoLayout(doc)).toThrow(autoError);
    await expect(autoLayoutParallel(doc)).rejects.toMatchObject(autoError);
    expect((await pg.checkSheet(doc, handLayout)).defects).toContainEqual(expect.objectContaining({ code: 'port-unplaced', location: '$.ports.core' }));
  });

  it('refuses a programmatic group port end even when its declaration is missing', async () => {
    const doc = parseInput(source);
    delete doc.groups.core!.ports;
    expect(() => autoLayout(doc)).toThrow(expect.objectContaining({
      code: 'GROUP_PORTS_UNSUPPORTED', path: '$.links[0].to',
    }));
    expect((await pg.checkSheet(doc, handLayout.replace('links: {}', 'links: {outside: auto}'))).defects).toContainEqual(expect.objectContaining({ code: 'port-unknown', location: '$.links[0].to' }));
    const from = { ...doc, links: [{ from: doc.links[0]!.to, to: doc.links[0]!.from }] };
    expect(() => autoLayout(from)).toThrow(expect.objectContaining({
      code: 'GROUP_PORTS_UNSUPPORTED', path: '$.links[0].from',
    }));
  });
});

describe('group ports and previously built layouts', () => {
  const oldSource = `portograph: 3
groups: {core: {}, edge: {}}
nodes: {leaf: {group: core}, relay: {group: edge}}
links: [[core, relay, {id: trunk}]]
`;
  const newSource = oldSource.replace('core: {}', 'core: {ports: [uplink]}').replace('[[core,', '[[core.uplink,');
  const old = parseInput(oldSource), document = parseInput(newSource);
  const hand = 'layout: 1\nnodes: {leaf: "1 1", relay: "3 1"}\nlinks: {trunk: S N}\n';
  const path = '$.groups.core.ports';
  const autoError = { code: 'GROUP_PORTS_UNSUPPORTED', path };
  const handError = { code: 'group-ports-unsupported', path };
  let drawing: pg.Drawing;
  let saved: string;
  let resolved: pg.ResolvedLayout;
  let result: pg.RouteResult;

  beforeAll(async () => {
    drawing = pg.layout(old, { fast: true }).drawing;
    saved = pg.saveAutoLayout(old, drawing);
    resolved = pg.checkLayoutText(old, hand).resolved!;
    result = await pg.routeLayout(old, resolved);
  });

  it('refuses stale hand geometry, routes, picture checks and exports', async () => {
    const { geometry, routes } = result;
    const stale = { code: 'layout-topology', path: '$.ports.core' };
    expect(() => pg.computeGeometry(document, resolved)).toThrow(expect.objectContaining(stale));
    expect(() => pg.checkPicture(document, resolved, result)).toThrow(expect.objectContaining(stale));
    for (const [name, run] of Object.entries({
      renderSvg: () => pg.renderSvg(document, geometry, routes),
      renderPng: () => pg.renderPng(document, geometry, routes),
      renderDrawio: () => pg.renderDrawio(document, geometry, routes),
      placeLabels: () => pg.placeLabels(document, geometry, routes),
    })) {
      expect(run, name).toThrow(expect.objectContaining(handError));
    }
    await expect(pg.routeLayout(document, resolved)).rejects.toMatchObject(stale);
    const auto = pg.checkLayoutText(old, hand.replace('S N', 'auto')).resolved!;
    await expect(pg.routeLayout(document, auto)).rejects.toMatchObject(stale);
  });

  it('refuses an older automatic drawing with the supplied or bound topology in Node and browser exports', async () => {
    const node = await import(pathToFileURL('dist/index.js').href) as typeof pg;
    const browser = await import(pathToFileURL('dist/browser.js').href) as typeof pg;
    for (const lib of [node, browser]) {
      const current = lib.parseInput(oldSource);
      const older = lib.layout(current, { fast: true }).drawing;
      const model = { document, drawing: older };
      for (const render of [
        () => lib.render(model), () => lib.drawio(model),
        () => lib.renderAutoSvg(older, undefined, {}, document),
        () => lib.renderAutoDrawio(older, undefined, document),
        () => lib.autoSvgDiagnostics(older, [], document), () => lib.autoDrawioDiagnostics(older, document),
        () => lib.viewportWarnings(older, document),
      ]) expect(render).toThrow(expect.objectContaining(autoError));
      // The drawing keeps the original topology as its binding source.
      current.groups.core!.ports = document.groups.core!.ports!;
      expect(() => lib.renderAutoSvg(older)).toThrow(expect.objectContaining(autoError));
      expect(() => lib.renderAutoDrawio(older)).toThrow(expect.objectContaining(autoError));
      if (lib === node) expect(() => lib.renderAutoPng(older)).toThrow(expect.objectContaining(autoError));
    }
  });

  it.each([null, { name: 'uplink' }, { length: 0 }, ''])('rejects malformed saved group ports %j before compacting', ports => {
    const tampered = JSON.parse(saved);
    tampered.document.groups.core.ports = ports;
    const error = expect.objectContaining({ code: 'INVALID_TYPE', path });
    expect(() => stringifyInput(tampered.document)).toThrow(error);
    expect(() => pg.restoreFinalLayout(JSON.stringify(tampered))).toThrow(error);
  });

  it('omits empty group port lists from the saved document itself', () => {
    const withEmpty = { ...old, groups: { ...old.groups, core: { ports: [] } } };
    expect(pg.saveAutoLayout(withEmpty, drawing)).toBe(saved);
  });

  it('reports the supported code and path before a stale topology digest mismatch', () => {
    expect(() => pg.restoreAutoLayout(document, saved)).toThrow(expect.objectContaining(autoError));
  });

  it('names the missing port list on the stale layout file', async () => {
    const { defects } = await pg.checkSheet(document, hand);
    expect(defects).toMatchObject([{ code: 'port-unplaced', location: '$.ports.core', ids: ['core'] }]);
  });

  it('reports the code and path through the automatic and import CLIs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pg-group-ports-'));
    try {
      const input = join(dir, 'input.yaml'), previous = join(dir, 'old.json'), drawio = join(dir, 'old.drawio');
      const output = join(dir, 'new.layout.yaml');
      const xml = pg.renderDrawio(old, result.geometry, result.routes, { layout: hand });
      writeFileSync(input, newSource);
      writeFileSync(previous, saved);
      writeFileSync(drawio, xml);
      const cli = (...args: string[]) => spawnSync(process.execPath, ['bin/portograph.mjs', ...args], { encoding: 'utf8' });
      for (const args of [['layout', input], ['render', input, '--layout', previous, '--format', 'svg']]) {
        const run = cli(...args, '-o', '-', '--diagnostics', 'json');
        expect(run.status).toBe(2);
        expect(run.stderr.trim().split('\n').map(line => JSON.parse(line))).toContainEqual(expect.objectContaining(autoError));
        expect(run.stdout).toBe('');
      }
      await expect(pg.importDrawio(document, xml)).rejects.toMatchObject(handError);
      const imported = cli('import-drawio', input, drawio, '-o', output);
      expect(imported.status).toBe(1);
      expect(imported.stderr).toContain(`${handError.code} ${path}`);
      expect(existsSync(output)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
