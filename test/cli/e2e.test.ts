import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateScaleYaml } from '../../scripts/scale-input.mjs';
import { layout, parse, serializeLayoutModel } from '../../src/index.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { forgingRouter, retrace } from '../route/forge-route.js';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = join(root, 'bin/portograph.mjs');
const temp = mkdtempSync(join(tmpdir(), 'portograph-cli-test-'));
const golden = join(root, 'goldens/m1-sip-edge.yaml');
const svgPath = join(temp, 'golden.svg');
const jsonPath = join(temp, 'golden.layout.json');
const scorePath = join(temp, 'golden.score.json');

async function command(args: string[], env: Record<string, string> = {}) {
  try {
    const output = await run(process.execPath, [cli, ...args], { cwd: temp,
      env: { ...process.env, PORTOGRAPH_FONT_DIRS: join(temp, 'fonts'), ...env }, maxBuffer: 64 * 1024 * 1024, timeout: 40000 });
    return { code: 0, ...output };
  } catch (error) {
    const failure = error as Error & { code: number; stdout: string; stderr: string };
    return { code: failure.code, stdout: failure.stdout, stderr: failure.stderr };
  }
}

/** A sheet whose two groups each carry an ignored `layout:` key: two GROUP_LAYOUT_IGNORED warnings. */
function repeatSheet(): string {
  const sheet = join(temp, 'repeat.yaml');
  writeFileSync(sheet, [
    'portograph: 2', 'profile: network', 'groups:',
    '  a: { tier: 0, layout: {} }', '  b: { tier: 1, layout: {} }',
    'nodes:', '  x: { group: a, class: router, ports: [100G] }', '  y: { group: b, class: router, ports: [100G] }',
    'links:', '  - [x.100G, y.100G]', ''].join('\n'));
  return sheet;
}

beforeAll(async () => {
  // A stand-in Verdana file, so the output of these tests does not depend on the fonts of the machine.
  mkdirSync(join(temp, 'fonts'));
  writeFileSync(join(temp, 'fonts', 'Verdana.ttf'), '');
  await run(process.execPath, [join(root, 'scripts/ensure-build.mjs')], { cwd: root, timeout: 30000 });
  const result = await command(['render', golden, '--output', svgPath]);
  expect(result.code, result.stderr).toBe(0);
  expect(result.stdout).toBe('');
}, 60000);
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe('real CLI', () => {
  it('names the owners of an authored junction that cannot share its arrival', async () => {
    const source = join(root, 'test/fixtures/authored-junction-review/shared-far.yaml');
    const result = await command(['render', source, '--diagnostics', 'json']);
    expect(result.code).toBe(3);
    const error = result.stderr.trim().split('\n').map(line => JSON.parse(line) as { code: string })
      .find(item => item.code === 'JUNCTION_NO_ROOM');
    expect(error).toMatchObject({ owners: [
      { kind: 'shared-stem' },
      { kind: 'link' },
      { kind: 'link' },
    ] });
  });

  it('migrates YAML and selects render layers while preserving structural geometry and score', async () => {
    const migrated = await command(['migrate', join(root, 'test/fixtures/migration/legacy.yaml')]);
    expect(migrated.code, migrated.stderr).toBe(0);
    expect(migrated.stdout).toContain('portograph: 2');
    const output = join(temp, 'overlay-only');
    const selected = await command(['render', '--layers', 'overlay', '-o', output, jsonPath]);
    expect(selected.code, selected.stderr).toBe(0);
    const svg = readFileSync(output, 'utf8');
    expect(svg).toContain('node-body');
    expect(svg).not.toContain('data-id="link-1"');
    expect(JSON.parse(readFileSync(`${output}.layout.json`, 'utf8'))).toEqual(JSON.parse(readFileSync(jsonPath, 'utf8')));
    expect(JSON.parse(readFileSync(`${output}.score.json`, 'utf8'))).toEqual(JSON.parse(readFileSync(scorePath, 'utf8')));
  });

  it('writes a draw.io document from the same layout, with the sidecars beside it', async () => {
    const output = join(temp, 'diagram.drawio');
    const written = await command(['render', '--format', 'drawio', '-o', output, jsonPath]);
    expect(written.code, written.stderr).toBe(0);
    expect(written.stdout).toBe('');
    const xml = readFileSync(output, 'utf8');
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    // Uncompressed, as a plain `<mxGraphModel>` child. draw.io reads either, its own default is
    // uncompressed, and the published schema models only this form.
    expect(xml).toContain('<mxGraphModel');
    expect(xml).not.toContain('compressed="true"');
    // The two mandatory root cells, and the sidecars named from the stem of either extension.
    expect(xml).toContain('<object id="0" label="" pg-schema="1"><mxCell/></object>');
    // With no `--icons`, the icons are draw.io's own bundled stencils, which resolve from the style
    // string and take paired `light-dark()` colours. No glyph is an embedded image, because an
    // embedded image cannot follow draw.io's dark appearance by any means.
    expect(xml).toContain('shape=mxgraph.cisco19.');
    expect(xml).not.toContain('shape=image');
    expect(JSON.parse(readFileSync(join(temp, 'diagram.layout.json'), 'utf8')))
      .toEqual(JSON.parse(readFileSync(jsonPath, 'utf8')));
    expect(JSON.parse(readFileSync(join(temp, 'diagram.score.json'), 'utf8')))
      .toEqual(JSON.parse(readFileSync(scorePath, 'utf8')));
    // The claim: choosing a format changes the artifact and nothing else. Same input, same layout,
    // same score — only the primary bytes differ.
    const svg = await command(['render', '-o', join(temp, 'diagram.svg'), jsonPath]);
    expect(svg.code, svg.stderr).toBe(0);
    expect(readFileSync(join(temp, 'diagram.svg'), 'utf8')).not.toBe(xml);
    expect(JSON.parse(readFileSync(join(temp, 'diagram.layout.json'), 'utf8')))
      .toEqual(JSON.parse(readFileSync(jsonPath, 'utf8')));
  });

  it('refuses more than 1000 authored nodes unless force is supplied', async () => {
    const input = join(temp, 'large.yaml');
    writeFileSync(input, ['portograph: 2', 'groups: {g: {tier: 0}}', 'nodes:',
      ...Array.from({ length: 1001 }, (_, i) => `  n${i}: {group: g}`), 'links: []'].join('\n'));
    const refused = await command(['layout', input]);
    expect(refused.code, refused.stderr).toBe(2);
    expect(refused.stderr).toContain('NODE_LIMIT');
    expect(refused.stdout).toBe('');
    const forced = await command(['layout', '--force', input]);
    expect(forced.code, forced.stderr).toBe(0);
    expect(Object.keys(JSON.parse(forced.stdout).nodes)).toHaveLength(1001);
    expect(forced.stderr).toContain('LARGE_DIAGRAM');
  });

  it('writes one coherent golden artifact set and renders final JSON regardless of extension', async () => {
    const model = JSON.parse(readFileSync(jsonPath, 'utf8'));
    const report = JSON.parse(readFileSync(scorePath, 'utf8'));
    expect(Object.keys(model.nodes)).toHaveLength(12);
    expect(model.links).toHaveLength(26);
    expect(report.snapshot.passed).toBe(true);
    expect(report.snapshot.metrics.crossings.count).toBe(0);
    const input = join(temp, 'saved.no-extension-rule');
    writeFileSync(input, JSON.stringify(model));
    const rendered = await command(['render', input]);
    expect(rendered.code, rendered.stderr).toBe(0);
    expect(rendered.stdout.trimEnd()).toBe(readFileSync(svgPath, 'utf8').trimEnd());
    const scored = await command(['score', input]);
    expect(scored.code, scored.stderr).toBe(0);
    expect(JSON.parse(scored.stdout).snapshot).toEqual(report.snapshot);
  });

  it('keeps geometry-locking CSS out of restored JSON rendering and emits no partial artifact', async () => {
    const model = JSON.parse(readFileSync(jsonPath, 'utf8'));
    model.document.css = '.node-body { stroke-width: 40px !important; }';
    const input = join(temp, 'forged-css.json'), output = join(temp, 'forged.svg');
    writeFileSync(input, JSON.stringify(model));
    const result = await command(['render', input, '--output', output]);
    expect(result.code).toBe(2);
    expect(result.stderr).toMatch(/css is not normalised/i);
    expect(result.stdout).toBe('');
    expect(readdirSync(temp).filter(name => name.startsWith('forged.'))).toEqual([]);
  });

  it('reports computed gate failure as 1, or 0 when allowed, with the same complete artifacts', async () => {
    // A fixture that fails a gate today: `flank-two-peers` with a `secondary` tall enough that its
    // port's far end falls inside the primary block's far-end range. The block is one run of slots,
    // so no single place for that port satisfies G5 — ticket 21's recorded residue, a limitation
    // rather than a defect, which is why it is a stable choice here. Earlier inputs were retired as
    // their tickets landed: the shared-port fan at ticket 20, plain `flank-two-peers` at 21, and a
    // fan-track diagram at 42 and 43.
    const input = join(temp, 'shared.yaml');
    writeFileSync(input, `portograph: 2
profile: network
groups:
  tier-group: { tier: 0 }
  flank-group: { align: left, of: tier-group }
nodes:
  primary: { group: tier-group, ports: { side: left, list: [p, p] } }
  secondary: { group: tier-group, size: { width: 50, height: 55 }, ports: { side: left, list: [p] } }
  flank: { group: flank-group, ports: { side: right, list: [p, p, p] } }
links:
  - [flank.p#1, primary.p#1]
  - [flank.p#2, primary.p#2]
  - [flank.p#3, secondary.p#1]
`);
    const output = join(temp, 'shared.svg');
    const first = await command(['render', input, '-o', output]);
    expect(first.code, first.stderr).toBe(1);
    const report = JSON.parse(readFileSync(join(temp, 'shared.score.json'), 'utf8'));
    expect(report.snapshot.gates.G5.passed).toBe(false);
    const normal = await command(['score', join(temp, 'shared.layout.json')]);
    const allowed = await command(['score', '--allow-gate-failures', join(temp, 'shared.layout.json')]);
    expect(normal.code).toBe(1);
    expect(allowed.code).toBe(0);
    expect(JSON.parse(allowed.stdout)).toEqual(JSON.parse(normal.stdout));
  });

  it('names each removed link in one warning, and fails with --fail-on-removed only when asked, with the artifacts written', async () => {
    // `link-10` of this fixture is left to the router; the forged answer retraces, the stitch refuses it and stage 8 removes the link.
    const text = readFileSync(join(root, 'goldens/synthetic/three-lateral-legs-stay-with-the-router.yaml'), 'utf8');
    const removed = await layout(parse(text), { createElkAttempt: createAttempt, createRouteAttempt: forgingRouter('link-10', retrace) });
    expect(removed.removedLinks).toEqual(['link-10']);
    const warnings = removed.diagnostics.filter(item => item.code === 'ROUTE_GAP_REJECTED' || item.code === 'ROUTE_CHECKPOINT_SKIPPED');
    expect(warnings).toHaveLength(1);
    const link = removed.links.find(item => item.id === 'link-10')!;
    const end = (ref: { node?: string; name?: string; ordinal?: number }): string => `${ref.node}.${ref.name}#${ref.ordinal}`;
    expect(warnings[0]!.severity).toBe('warning');
    expect(warnings[0]!.message).toContain(`link-10 was removed (${end(link.attachments!.from)} to ${end(link.attachments!.to)}, document link ${link.sourceIndex}): `);

    const removedJson = join(temp, 'removed.layout.json');
    writeFileSync(removedJson, serializeLayoutModel(removed));
    // A sheet with no removal, for the other half of the flag.
    const drawnJson = join(temp, 'drawn.layout.json');
    writeFileSync(drawnJson, serializeLayoutModel(await layout(parse(text), { createElkAttempt: createAttempt, createRouteAttempt: forgingRouter('none', points => points) })));

    // This fixture fails a gate with or without the removal, so every run allows gate failures: the exit code then shows the flag alone.
    const allow = '--allow-gate-failures';
    for (const verb of ['score', 'render'] as const) {
      const out = join(temp, `removed-${verb}.svg`);
      const to = verb === 'render' ? ['-o', out] : [];
      const plain = await command([verb, removedJson, ...to, allow]);
      expect(plain.code, plain.stderr).toBe(0);
      expect(plain.stderr).toContain('ROUTE_GAP_REJECTED');
      expect(plain.stderr).not.toContain('link(s) removed');
      const strict = await command([verb, removedJson, ...to, allow, '--fail-on-removed']);
      expect(strict.code, strict.stderr).toBe(1);
      expect(strict.stderr).toContain('portograph: 1 link(s) removed by the router');
      expect(strict.stderr).toContain('link-10 was removed (');
      if (verb === 'score') expect(JSON.parse(strict.stdout)).toEqual(JSON.parse(plain.stdout));
      // A sheet with no removal still exits 0 with the flag.
      const clean = await command([verb, drawnJson, ...(verb === 'render' ? ['-o', join(temp, 'drawn.svg')] : []), allow, '--fail-on-removed']);
      expect(clean.code, clean.stderr).toBe(0);
      expect(clean.stderr).not.toContain('link(s) removed');
    }
    expect(readFileSync(join(temp, 'removed-render.svg'), 'utf8')).toContain('<svg');
    expect(JSON.parse(readFileSync(join(temp, 'removed-render.score.json'), 'utf8')).snapshot.counters.removedLinks).toBe(1);
    // The draw.io file prints the same warning, and the flag works there too.
    const drawio = await command(['render', removedJson, '--format', 'drawio', '-o', join(temp, 'removed.drawio'), allow, '--fail-on-removed']);
    expect(drawio.code, drawio.stderr).toBe(1);
    expect(drawio.stderr).toContain('link-10 was removed (');
    expect(readFileSync(join(temp, 'removed.drawio'), 'utf8')).toContain('<mxfile');
    const json = await command(['score', removedJson, allow, '--fail-on-removed', '--diagnostics', 'json']);
    expect(json.code).toBe(1);
    expect(json.stderr).toContain('"code":"LINKS_REMOVED"');
  });

  it('refuses an edited layout JSON whose group meta key would make invalid XML, and writes no file (field ticket 07, review 1)', async () => {
    const fixture = join(root, 'goldens/synthetic/drawio-group-meta.yaml');
    const first = await command(['render', fixture, '-o', join(temp, 'group-meta.svg')]);
    expect(first.code, first.stderr).toBe(0);
    const saved = JSON.parse(readFileSync(join(temp, 'group-meta.layout.json'), 'utf8'));
    saved.document.frames.west.meta = { 'floor number': 2 };
    writeFileSync(join(temp, 'edited.layout.json'), JSON.stringify(saved));
    const result = await command(['render', join(temp, 'edited.layout.json'), '--format', 'drawio', '-o', join(temp, 'edited.drawio')]);
    expect(result.code, result.stderr).toBe(2);
    expect(result.stderr).toContain('Invalid meta at $.frames.west.meta.floor number: BAD_META_KEY');
    expect(readdirSync(temp)).not.toContain('edited.drawio');
  });

  it('rejects usage and input errors without writing stdout', async () => {
    for (const args of [['render'], ['render', golden, 'extra'], ['render', '--unknown', golden],
      ['render', '--layers', 'invalid', golden], ['render', join(temp, 'missing')], ['score', golden]]) {
      const result = await command(args);
      expect(result.code, result.stderr).toBe(2);
      expect(result.stdout).toBe('');
    }
  });

  it('keeps all existing artifacts when one output destination is invalid', async () => {
    const output = join(temp, 'existing.svg'), layout = join(temp, 'existing.layout.json');
    writeFileSync(output, 'original SVG');
    writeFileSync(layout, 'original layout');
    mkdirSync(join(temp, 'existing.score.json'));
    const result = await command(['render', jsonPath, '--output', output]);
    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
    expect(readFileSync(output, 'utf8')).toBe('original SVG');
    expect(readFileSync(layout, 'utf8')).toBe('original layout');
    expect(readdirSync(temp).some(name => name.startsWith('.portograph-'))).toBe(false);
  });

  it('terminates real layout computation and its worker-host process at the command deadline', async () => {
    const input = join(temp, 'deadline.yaml'), output = join(temp, 'deadline.svg');
    writeFileSync(input, generateScaleYaml({ nodes: 1000 }).yaml);
    // The deadline clock starts when the ELK worker starts, not at the command start: parse and size
    // of this sheet take 0.4 s on a fast host and more than 1 s on a loaded one. ELK alone runs for
    // about 25 s on a fast host, so the deadline always lands during real ELK work.
    const deadlineMs = 1000;
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string; afterElkMs: number }>(resolve => {
      const child = spawn(process.execPath, [cli, 'render', input, '--output', output], { cwd: temp,
        env: { ...process.env, PORTOGRAPH_FONT_DIRS: join(temp, 'fonts'), PORTOGRAPH_PROGRESS: '1',
          PORTOGRAPH_COMMAND_DEADLINE_MS: String(deadlineMs), PORTOGRAPH_COMMAND_DEADLINE_FROM: 'elk-worker' } });
      let stdout = '', stderr = '', elkSeenAt: number | undefined;
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => {
        stderr += chunk;
        if (elkSeenAt === undefined && stderr.includes('portograph: ELK worker started')) elkSeenAt = Date.now();
      });
      child.on('close', code => resolve({ code, stdout, stderr, afterElkMs: Date.now() - (elkSeenAt ?? Number.NaN) }));
    });
    expect(result.code, result.stderr).toBe(3);
    expect(result.stderr).toContain(`COMMAND_DEADLINE: the command did not finish within ${deadlineMs} ms after the ELK worker started`);
    expect(result.stderr).toContain('portograph: size took');
    expect(result.stderr).toContain('portograph: ELK worker started');
    // The kill landed inside ELK: the skeleton stage never finished.
    expect(result.stderr).not.toContain('portograph: skeleton took');
    // The parent arms the deadline before it writes the ELK line, so only the kill can end the run this soon.
    expect(result.afterElkMs).toBeLessThan(deadlineMs + 3000);
    expect(result.stdout).toBe('');
    const match = /compute process (\d+)/.exec(result.stderr);
    expect(match).not.toBeNull();
    expect(() => process.kill(Number(match![1]), 0)).toThrow();
    expect(readdirSync(temp).filter(name => /^deadline\.(svg|layout\.json|score\.json)$/.test(name))).toEqual([]);
  });

  it('takes --deadline over the environment hook, and refuses a bad value as a usage error', async () => {
    const output = join(temp, 'flag.svg');
    const flagged = await command(['render', golden, '--output', output, '--deadline', '0.001'], { PORTOGRAPH_COMMAND_DEADLINE_MS: '600000' });
    expect(flagged.code, flagged.stderr).toBe(3);
    expect(flagged.stderr).toContain('COMMAND_DEADLINE: the command did not finish within 1 ms;');
    const bad = await command(['render', golden, '--output', output, '--deadline', 'soon']);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('--deadline needs a positive number of seconds');
    expect(readdirSync(temp).filter(name => name.startsWith('flag.'))).toEqual([]);
  });

  it('--progress prints the stage lines with the attempt number and the elapsed time, as the environment variable does', async () => {
    const flagged = await command(['layout', golden, '--progress']);
    expect(flagged.code, flagged.stderr).toBe(0);
    expect(flagged.stderr).toMatch(/portograph: compute process \d+/);
    expect(flagged.stderr).toMatch(/portograph: size took \d+ ms, \d+ ms left \(attempt 1, \d+\.\d s elapsed\)/);
    expect(flagged.stderr).toMatch(/portograph: ELK worker started \(attempt 1, \d+\.\d s elapsed\)/);
    const quiet = await command(['layout', golden]);
    expect(quiet.stderr).not.toContain('took');
    const env = await command(['layout', golden], { PORTOGRAPH_PROGRESS: '1' });
    expect(env.stderr).toMatch(/portograph: size took .*\(attempt 1, /);
  });

  it('numbers the attempt of every placement run, also before its first ELK call', async () => {
    // The growth choice lays the sheet out a second time, so a second `resolve` and a second ELK worker start follow the first.
    const sheet = join(root, 'goldens/synthetic/a-child-under-two-parents-grows-when-the-whole-sheet-is-better.yaml');
    const result = await command(['layout', sheet, '--progress', '--output', join(temp, 'attempts.json')]);
    expect(result.code, result.stderr).toBe(0);
    const lines = result.stderr.split('\n');
    const resolves = lines.filter(line => line.startsWith('portograph: resolve took'));
    expect(resolves.length).toBeGreaterThanOrEqual(2);
    expect(resolves[0]).toMatch(/\(attempt 1, /);
    expect(resolves[1]).toMatch(/\(attempt 2, /);
    expect(lines.filter(line => line.startsWith('portograph: ELK worker started')).slice(0, 2).map(line => /attempt (\d+)/.exec(line)![1])).toEqual(['1', '2']);
  });

  it('writes --progress as JSON lines under --diagnostics json, and refuses it where no stage is reported', async () => {
    const json = await command(['layout', golden, '--progress', '--diagnostics', 'json', '--output', join(temp, 'pj.json')]);
    expect(json.code, json.stderr).toBe(0);
    const objects = json.stderr.trim().split('\n').map(line => JSON.parse(line) as { kind: string; stage?: string; attempt?: number });
    expect(objects.some(item => item.kind === 'progress' && item.stage === 'size' && item.attempt === 1)).toBe(true);
    const score = await command(['score', jsonPath, '--progress']);
    expect(score.code).toBe(2);
    expect(score.stderr).toContain('does not accept --progress');
    const restored = await command(['render', jsonPath, '--progress', '--output', join(temp, 'pj.svg')]);
    expect(restored.code).toBe(2);
    expect(restored.stderr).toContain('--progress applies to a YAML input');
  });

  it('bounds the stdin read by --deadline and counts it in the command time', async () => {
    const result = await new Promise<{ code: number | null; stderr: string; ms: number }>(resolve => {
      const started = Date.now();
      const child = spawn(process.execPath, [cli, 'layout', '-', '--deadline', '0.5'], { cwd: temp, env: { ...process.env, PORTOGRAPH_FONT_DIRS: join(temp, 'fonts') } });
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk; });
      // The pipe is never closed: only the deadline can end the command.
      child.on('close', code => resolve({ code, stderr, ms: Date.now() - started }));
    });
    expect(result.code, result.stderr).toBe(3);
    expect(result.stderr).toContain('COMMAND_DEADLINE: the command did not finish within 500 ms; stdin was not complete');
    expect(result.ms).toBeLessThan(10000);
  });

  it('prints nothing of a diagnostic after COMMAND_DEADLINE, and the summary counts what was printed', async () => {
    const sheet = repeatSheet();
    for (let round = 0; round < 3; round += 1) {
      const result = await command(['layout', sheet, '--deadline', '0.02']);
      expect(result.code, result.stderr).toBe(3);
      const lines = result.stderr.trim().split('\n');
      const at = lines.findIndex(line => line.includes('COMMAND_DEADLINE'));
      expect(at).toBeGreaterThanOrEqual(0);
      const after = lines.slice(at + 1);
      const printed = lines.slice(0, at).filter(line => line.includes('GROUP_LAYOUT_IGNORED at')).length;
      expect(after).toEqual(printed > 1 ? [`portograph: summary: GROUP_LAYOUT_IGNORED occurred ${printed} times`] : []);
    }
  });

  it('ends the text output of a failed command with the summary line too', async () => {
    const sheet = join(temp, 'unknown.yaml');
    writeFileSync(sheet, ['portograph: 2', 'profile: network', 'colour: red', 'shade: dark', 'groups:', '  a: { tier: 0 }',
      'nodes:', '  x: { group: a, class: router, ports: [100G] }', 'links: []', ''].join('\n'));
    const result = await command(['layout', sheet]);
    expect(result.code, result.stderr).toBe(2);
    expect(result.stderr.trim().split('\n').at(-1)).toBe('portograph: summary: UNKNOWN_KEY occurred 2 times');
  });

  it('ends the text output with one summary line per repeated code, and keeps every line and the JSON items', async () => {
    const sheet = repeatSheet();
    const text = await command(['layout', sheet, '--output', join(temp, 'repeat.json')]);
    expect(text.code, text.stderr).toBe(0);
    const lines = text.stderr.trim().split('\n');
    expect(lines.filter(line => line.includes('GROUP_LAYOUT_IGNORED at'))).toHaveLength(2);
    expect(lines.at(-1)).toBe('portograph: summary: GROUP_LAYOUT_IGNORED occurred 2 times');
    const json = await command(['layout', sheet, '--output', join(temp, 'repeat2.json'), '--diagnostics', 'json']);
    expect(json.stderr).not.toContain('summary');
    expect(json.stderr.trim().split('\n').filter(line => line.includes('GROUP_LAYOUT_IGNORED'))).toHaveLength(2);
  });

  it('counts the command deadline from the command start without the test hook, and refuses an unknown hook value', async () => {
    const output = join(temp, 'early.svg');
    const result = await command(['render', golden, '--output', output], { PORTOGRAPH_COMMAND_DEADLINE_MS: '1', PORTOGRAPH_PROGRESS: '1' });
    expect(result.code, result.stderr).toBe(3);
    expect(result.stderr).toContain('COMMAND_DEADLINE: the command did not finish within 1 ms;');
    expect(result.stdout).toBe('');
    // The library load had already used the 1 ms: no compute process starts for a command with no time left.
    expect(result.stderr).not.toContain('compute process');
    expect(readdirSync(temp).filter(name => name.startsWith('early.'))).toEqual([]);
    const unknown = await command(['render', golden, '--output', output], { PORTOGRAPH_COMMAND_DEADLINE_FROM: 'start' });
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('PORTOGRAPH_COMMAND_DEADLINE_FROM must be elk-worker');
  });

  /** A scratch preload for the compute child only (it has an IPC channel): `mode` picks what the child does. */
  function scratchChild(mode: 'descendant' | 'busy' | 'crash'): Record<string, string> {
    const preload = join(temp, `scratch-${mode}.mjs`);
    writeFileSync(preload, [
      "import { spawn } from 'node:child_process';",
      'if (process.send) {',
      mode === 'crash'
        ? "  process.on('message', () => { process.stderr.write('crash marker\\n'); process.exit(23); });"
        : "  spawn('sleep', ['6'], { stdio: ['ignore', 'ignore', 'inherit'], detached: true }).unref();",
      mode === 'busy' ? "  process.on('message', () => { for (;;) { /* busy */ } });" : '',
      '}', ''].join('\n'));
    return { NODE_OPTIONS: `--import ${preload}` };
  }

  it('ends at the deadline when a descendant of the compute process keeps its stderr open, on time and busy', async () => {
    const legacy = join(root, 'test/fixtures/migration/legacy.yaml');
    const started = Date.now();
    const onTime = await command(['migrate', legacy, '--output', join(temp, 'desc.yaml'), '--deadline', '2'], scratchChild('descendant'));
    expect(onTime.code, onTime.stderr).toBe(0);
    expect(readFileSync(join(temp, 'desc.yaml'), 'utf8')).toContain('portograph: 2');
    expect(Date.now() - started).toBeLessThan(4000);
    const busyStarted = Date.now();
    const busy = await command(['migrate', legacy, '--output', join(temp, 'busy.yaml'), '--deadline', '0.8'], scratchChild('busy'));
    expect(busy.code, busy.stderr).toBe(3);
    expect(busy.stderr).toContain('COMMAND_DEADLINE');
    expect(readdirSync(temp).filter(name => name === 'busy.yaml')).toEqual([]);
    expect(Date.now() - busyStarted).toBeLessThan(3500);
  });

  it('writes the output of a crashing compute process as JSON records under --diagnostics json', async () => {
    const result = await command(['migrate', join(root, 'test/fixtures/migration/legacy.yaml'), '--diagnostics', 'json'], scratchChild('crash'));
    expect(result.code, result.stderr).toBe(3);
    const records = result.stderr.trim().split('\n').map(line => JSON.parse(line) as { kind: string; stream?: string; text?: string });
    expect(records.some(item => item.kind === 'child-output' && item.stream === 'stderr' && item.text!.includes('crash marker'))).toBe(true);
    const text = await command(['migrate', join(root, 'test/fixtures/migration/legacy.yaml')], scratchChild('crash'));
    expect(text.stderr).toContain('crash marker');
  });

  it('takes a stdin that says exactly deadline as a document, not as the timer', async () => {
    const result = await new Promise<{ code: number | null; stderr: string }>(resolve => {
      const child = spawn(process.execPath, [cli, 'layout', '-', '--deadline', '8'], { cwd: temp, env: { ...process.env, PORTOGRAPH_FONT_DIRS: join(temp, 'fonts') } });
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('close', code => resolve({ code, stderr }));
      child.stdin.end('deadline');
    });
    expect(result.code, result.stderr).toBe(2);
    expect(result.stderr).not.toContain('COMMAND_DEADLINE');
  });

  it('counts a warning of the parent and the same code of the child in one summary', async () => {
    const stored = JSON.parse(readFileSync(jsonPath, 'utf8')) as { diagnostics: Record<string, unknown>[] };
    stored.diagnostics = [{ stage: 'parse', severity: 'warning', code: 'FONT_MISSING', message: 'a stored font warning' }];
    const path = join(temp, 'stored-font.layout.json');
    writeFileSync(path, JSON.stringify(stored));
    const empty = join(temp, 'no-fonts-stored');
    mkdirSync(empty, { recursive: true });
    const result = await command(['render', path, '--output', join(temp, 'stored-font.svg')], { PORTOGRAPH_FONT_DIRS: empty });
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr.split('\n').filter(line => line.includes('warning: FONT_MISSING'))).toHaveLength(2);
    expect(result.stderr.trim().split('\n').at(-1)).toBe('portograph: summary: FONT_MISSING occurred 2 times');
  });

  it('reports the time left to the watchdog deadline under the ELK test hook', async () => {
    const result = await command(['layout', golden, '--progress', '--deadline', '300', '--output', join(temp, 'hook.json')], { PORTOGRAPH_COMMAND_DEADLINE_FROM: 'elk-worker' });
    expect(result.code, result.stderr).toBe(0);
    const lefts = [...result.stderr.matchAll(/took \d+ ms, (\d+) ms left/g)].map(match => Number(match[1]));
    expect(lefts.length).toBeGreaterThan(3);
    expect(Math.max(...lefts)).toBeLessThanOrEqual(300000);
    // The stages before the ELK worker run under the 120 s startup watchdog.
    expect(lefts[0]!).toBeLessThanOrEqual(120000);
  });

  it('writes the same bytes on two runs, and keeps the stage timings only on request', async () => {
    const [a, b] = [join(temp, 'det-a.svg'), join(temp, 'det-b.svg')];
    for (const path of [a, b]) expect((await command(['render', golden, '-o', path])).code).toBe(0);
    for (const suffix of ['.layout.json', '.score.json']) {
      expect(readFileSync(a.replace('.svg', suffix), 'utf8')).toBe(readFileSync(b.replace('.svg', suffix), 'utf8'));
    }
    expect(readFileSync(a, 'utf8')).toBe(readFileSync(b, 'utf8'));
    expect(readFileSync(a.replace('.svg', '.layout.json'), 'utf8')).not.toContain('durationMs');
    expect(JSON.parse(readFileSync(a.replace('.svg', '.score.json'), 'utf8')).runtime).toEqual({ stages: [] });
    const timed = join(temp, 'det-timed.svg');
    expect((await command(['render', '--timings', golden, '-o', timed])).code).toBe(0);
    expect(readFileSync(timed.replace('.svg', '.layout.json'), 'utf8')).toContain('durationMs');
    expect(readFileSync(timed.replace('.svg', '.score.json'), 'utf8')).toContain('"runtime"');
  });

  it('names file, line and column for a schema error and for a syntax error, without a cascade', async () => {
    const schema = join(temp, 'schema.yaml');
    writeFileSync(schema, 'portograph: 2\ngroups:\n  g: { tier: 0 }\nnodes:\n  a:\n    group: g\n    colour: red\n');
    const unknown = await command(['layout', schema]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain(`UNKNOWN_KEY at ${schema}:7:5 ($.nodes.a.colour)`);
    const syntax = join(temp, 'syntax.yaml');
    writeFileSync(syntax, 'portograph: 2\ngroups:\n  g: { tier: 0\nnodes: {}\n');
    const broken = await command(['layout', syntax]);
    expect(broken.code).toBe(2);
    expect(broken.stderr).toMatch(new RegExp(`INVALID_YAML at ${syntax}:\\d+:\\d+:`));
    expect(broken.stderr.match(/portograph: error:/g)).toHaveLength(1);
  });

  it('reads the document from stdin with -, names it <stdin> in diagnostics, and writes to stdout with -o -', async () => {
    const text = readFileSync(golden, 'utf8');
    const piped = await new Promise<{ code: number | null; stdout: string; stderr: string }>(resolve => {
      const child = spawn(process.execPath, [cli, 'layout', '-', '-o', '-'], { cwd: temp });
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('close', code => resolve({ code, stdout, stderr }));
      child.stdin.end(text);
    });
    expect(piped.code, piped.stderr).toBe(0);
    const direct = await command(['layout', golden]);
    expect(piped.stdout).toBe(direct.stdout);
    const bad = await new Promise<{ code: number | null; stderr: string }>(resolve => {
      const child = spawn(process.execPath, [cli, 'layout', '-'], { cwd: temp });
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('close', code => resolve({ code, stderr }));
      child.stdin.end('portograph: 2\ngroups:\n  g: { tier: 0 }\nnodes:\n  a:\n    group: g\n    colour: red\n');
    });
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('UNKNOWN_KEY at <stdin>:7:5 ($.nodes.a.colour)');
  });

  it('writes diagnostics and status lines as one JSON object per line with --diagnostics json', async () => {
    const schema = join(temp, 'json.yaml');
    writeFileSync(schema, 'portograph: 2\ngroups:\n  g: { tier: 0 }\nnodes:\n  a:\n    group: g\n    colour: red\n');
    const result = await command(['layout', schema, '--diagnostics', 'json']);
    expect(result.code).toBe(2);
    const lines = result.stderr.trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({ kind: 'diagnostic', code: 'UNKNOWN_KEY', severity: 'error', path: '$.nodes.a.colour', source: schema, line: 7, column: 5 });
    expect(lines.every(line => typeof line.message === 'string' && typeof line.severity === 'string')).toBe(true);
    const wrote = await command(['render', golden, '-o', join(temp, 'json-out.svg'), '--diagnostics=json']);
    expect(wrote.code, wrote.stderr).toBe(0);
    expect(JSON.parse(wrote.stderr.trim().split('\n').at(-1)!)).toMatchObject({ kind: 'status', severity: 'info', code: 'WROTE' });
    const usage = await command(['layout', schema, '--diagnostics', 'json', '--nope']);
    expect(usage.code).toBe(2);
    expect(JSON.parse(usage.stderr.trim())).toMatchObject({ kind: 'status', severity: 'error', code: 'USAGE' });
  });

  it('warns on stderr when Verdana is not installed, for render and layout, and not otherwise', async () => {
    const empty = join(temp, 'no-fonts');
    mkdirSync(empty);
    for (const verb of ['render', 'layout']) {
      const missing = await command([verb, golden, '--output', join(temp, `font-${verb}.out`)], { PORTOGRAPH_FONT_DIRS: empty });
      expect(missing.code, missing.stderr).toBe(0);
      expect(missing.stderr).toContain('Verdana is not installed');
      const present = await command([verb, golden, '--output', join(temp, `font-${verb}.out`)]);
      expect(present.stderr).not.toContain('Verdana');
    }
    const asJson = await command(['layout', golden, '--output', join(temp, 'font-json.out'), '--diagnostics=json'], { PORTOGRAPH_FONT_DIRS: empty });
    expect(JSON.parse(asJson.stderr.trim().split('\n')[0]!)).toMatchObject({ kind: 'status', severity: 'warning', code: 'FONT_MISSING' });
  });

  it('builds dist/index.js and dist/index.cjs with the export keys of src/index.ts', async () => {
    const wanted = Object.keys(await import('../../src/index.js')).sort();
    const esm = Object.keys(await import(join(root, 'dist/index.js'))).sort();
    const cjs = Object.keys(createRequire(import.meta.url)(join(root, 'dist/index.cjs'))).sort();
    expect(esm).toEqual(wanted);
    expect(cjs).toEqual(wanted);
  });
});
