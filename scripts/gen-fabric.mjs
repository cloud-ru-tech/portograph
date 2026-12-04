#!/usr/bin/env node
/**
 * Generate portograph data, without executing netlab or evaluating expressions.
 * Usage: node scripts/gen-fabric.mjs --help
 * Reference: https://netlab.tools/plugins/fabric/ (read 2026-11-06).
 * Pinned documentation: https://github.com/ipspace/netlab/blob/4c3280eafa905a1f4b150a61f8d0e7484c64e1c6/docs/plugins/fabric.md
 * This portograph-owned subset adds one optional host per leaf and session overlays.
 */
import process from 'node:process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

/** @typedef {{ spines: number, leafs: number, hostsPerLeaf: 0 | 1, mode: 'ibgp' | 'ebgp', sessions?: boolean, bars?: boolean, wrapLines?: 'auto' | number, overlayOnly?: boolean, lag?: number, pairs?: boolean }} FabricParameters */

const REFERENCE = 'https://github.com/ipspace/netlab/blob/4c3280eafa905a1f4b150a61f8d0e7484c64e1c6/docs/plugins/fabric.md';
const AUTO_WIDTH = 1600;
const USAGE = `Usage: node scripts/gen-fabric.mjs --spines <positive integer> --leafs <positive integer> --hostsPerLeaf <0|1> --mode <ibgp|ebgp> [--sessions] [--bars] [--lines <auto|N> (auto writes layout.maxWidth: ${AUTO_WIDTH})] [--overlay-only] [--lag <N>] [--pairs (even leaf count)]`;

/** @param {string} name @param {string | undefined} value @returns {number} */
function decimalInteger(name, value) {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) throw new TypeError(`${name} must be written with decimal digits only`);
  return Number(value);
}

/** @param {FabricParameters} parameters @returns {string} */
export function generateFabric(parameters) {
  const { spines, leafs, hostsPerLeaf, mode, sessions = false, bars = false, wrapLines, overlayOnly = false, lag = 1, pairs = false } = parameters;
  for (const [name, value] of [['spines', spines], ['leafs', leafs], ['lag', lag], ...(wrapLines === undefined || wrapLines === 'auto' ? [] : [['lines', wrapLines]])]) {
    if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} must be a positive safe integer`);
  }
  if (hostsPerLeaf !== 0 && hostsPerLeaf !== 1) throw new TypeError('hostsPerLeaf must be 0 or 1');
  if (mode !== 'ibgp' && mode !== 'ebgp') throw new TypeError('mode must be ibgp or ebgp');
  for (const [name, value] of [['sessions', sessions], ['bars', bars], ['overlay-only', overlayOnly], ['pairs', pairs]]) {
    if (typeof value !== 'boolean') throw new TypeError(`${name} must be a boolean`);
  }
  if (overlayOnly && lag !== 1) throw new TypeError('--overlay-only cannot write physical --lag links');
  if (overlayOnly && pairs) throw new TypeError('--overlay-only cannot write routed duo links');
  if (pairs && leafs % 2 !== 0) throw new TypeError('--pairs requires an even leaf count');

  const canton = mode === 'ibgp' && !overlayOnly;
  const leafRow = mode === 'ibgp' || overlayOnly || wrapLines !== undefined || pairs;
  const withSessions = sessions || overlayOnly;
  const fieldOptions = [bars && 'bars=true', wrapLines !== undefined && `lines=${wrapLines}`, overlayOnly && 'overlayOnly=true', lag !== 1 && `lag=${lag}`, pairs && 'pairs=true'].filter(Boolean);
  const duoCount = pairs ? leafs / 2 : 0;
  const shapeKey = bars ? ', shape: bar' : '';
  const linesKey = wrapLines === undefined ? '' : `, lines: ${wrapLines}`;
  const layout = [];
  if (wrapLines === 'auto') layout.push(`maxWidth: ${AUTO_WIDTH}`);
  if (overlayOnly) layout.push('overlayOverBodies: true');

  const lines = [
    '# Generator: scripts/gen-fabric.mjs',
    `# Parameters: spines=${spines} leafs=${leafs} hostsPerLeaf=${hostsPerLeaf} mode=${mode} sessions=${sessions}${fieldOptions.length ? ` ${fieldOptions.join(' ')}` : ''}`,
    `# Netlab reference: ${REFERENCE}`,
    '# Reference page: https://netlab.tools/plugins/fabric/ (read 2026-11-06)',
    `# Physical links: ${overlayOnly ? 0 : (spines * lag + hostsPerLeaf) * leafs + duoCount}; nodes: ${spines + leafs + hostsPerLeaf * leafs}`,
    withSessions ? `# Sessions: ${spines * leafs} overlay (class flow), generated ${mode.toUpperCase()} spine-to-leaf sessions` : '# Sessions: none',
    'portograph: 2',
    'profile: network',
    `title: "Fabric ${spines}x${leafs}, ${hostsPerLeaf} host per leaf, ${mode.toUpperCase()}"`,
    ...(layout.length ? [`layout: { ${layout.join(', ')} }`] : []),
    'groups:',
  ];
  if (canton) {
    lines.push(
      '  as65000: { label: "AS 65000" }',
      `  spines: { tier: 0, label: spines${bars ? shapeKey : ', canton: as65000'} }`,
      `  leafs: { tier: 1, label: leafs, canton: as65000${linesKey} }`,
    );
  } else {
    lines.push(`  spines: { tier: 0, label: ${mode === 'ibgp' ? 'spines' : '"AS 65100"'}${shapeKey} }`);
    if (leafRow) lines.push(`  leafs: { tier: 1, label: leafs${linesKey} }`);
    else for (let leaf = 1; leaf <= leafs; leaf++) lines.push(`  leafs-L${leaf}: { tier: 1, label: "AS ${65000 + leaf}" }`);
  }
  if (hostsPerLeaf) lines.push('  hosts: { tier: 2, label: hosts }');
  lines.push('nodes:');
  for (let spine = 1; spine <= spines; spine++) lines.push(`  S${spine}: { group: spines, class: ${mode === 'ibgp' ? 'rr' : 'router'} }`);
  for (let leaf = 1; leaf <= leafs; leaf++) lines.push(`  L${leaf}: { group: ${leafRow ? 'leafs' : `leafs-L${leaf}`}, class: router, icon: router }`);
  if (hostsPerLeaf) for (let leaf = 1; leaf <= leafs; leaf++) lines.push(`  H${leaf}: { group: hosts, class: host, icon: server }`);
  if (pairs) {
    lines.push('duos:');
    for (let duo = 1; duo <= duoCount; duo++) lines.push(`  D${duo}: { nodes: [L${2 * duo - 1}, L${2 * duo}] }`);
  }
  lines.push('links:');
  // Keep fabric links first, then host links, as in netlab. Duo links follow the other physical links.
  if (!overlayOnly) {
    // Keep individual bar drops out of an inferred group-link. Parallel links must still form bundles.
    const directRoute = bars && lag === 1 ? ', route: orthogonal' : '';
    for (let spine = 1; spine <= spines; spine++) for (let leaf = 1; leaf <= leafs; leaf++) for (let member = 1; member <= lag; member++) {
      lines.push(`  - { id: phy-S${spine}-L${leaf}${lag === 1 ? '' : `-${member}`}, from: S${spine}, to: L${leaf}${directRoute} }`);
    }
    if (hostsPerLeaf) for (let leaf = 1; leaf <= leafs; leaf++) lines.push(`  - { id: phy-H${leaf}-L${leaf}, from: H${leaf}, to: L${leaf} }`);
    for (let duo = 1; duo <= duoCount; duo++) lines.push(`  - { id: duo-D${duo}, from: L${2 * duo - 1}, to: L${2 * duo} }`);
  }
  if (withSessions) {
    let session = 0;
    for (let spine = 1; spine <= spines; spine++) for (let leaf = 1; leaf <= leafs; leaf++) {
      lines.push(`  - { id: ses-${String(++session).padStart(2, '0')}, from: S${spine}, to: L${leaf}, class: flow, label: ${mode.toUpperCase()} }`);
    }
  }
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: {
      spines: { type: 'string' }, leafs: { type: 'string' },
      hostsPerLeaf: { type: 'string' }, mode: { type: 'string' },
      sessions: { type: 'boolean', default: false }, help: { type: 'boolean' },
      bars: { type: 'boolean' }, lines: { type: 'string' }, 'overlay-only': { type: 'boolean' }, lag: { type: 'string' }, pairs: { type: 'boolean' },
    } });
    if (values.help) process.stdout.write(`${USAGE}\n`);
    else process.stdout.write(generateFabric({
      spines: decimalInteger('spines', values.spines), leafs: decimalInteger('leafs', values.leafs),
      hostsPerLeaf: decimalInteger('hostsPerLeaf', values.hostsPerLeaf), mode: values.mode, sessions: values.sessions,
      bars: values.bars, overlayOnly: values['overlay-only'], pairs: values.pairs,
      wrapLines: values.lines === undefined || values.lines === 'auto' ? values.lines : decimalInteger('lines', values.lines),
      lag: values.lag === undefined ? undefined : decimalInteger('lag', values.lag),
    }));
  } catch (error) {
    process.stderr.write(`${error.message}\n${USAGE}\n`);
    process.exitCode = 2;
  }
}
