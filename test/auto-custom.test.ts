import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cssColour, customPaint } from '../src/auto/custom.js';
import { parse } from '../src/input.js';

const ROOT = resolve(import.meta.dirname, '..');

describe('customPaint selectors, cascade, and normalization', () => {
  it('returns empty resolver and no warnings for absent or blank css', () => {
    for (const css of [undefined, '', '   \n\t  ']) {
      const paint = customPaint(css, 'light', 'svg');
      expect(paint.warnings).toEqual([]);
      expect(paint.resolve(['nodes', 'node router', 'node-body router'])).toEqual({});
      expect(paint.resolve([])).toEqual({});
    }
  });

  it('resolves class selectors, descendant and child combinators, specificity, !important, and sheet order', () => {
    const css = [
      '.node-body { fill: #eee; stroke: black; }',
      '.node.router .node-body { fill: #fde68a; }',
      '.node-body.router { fill: #123456; }',
      '.links > .link.backup .link-line { stroke-dasharray: 4px, 2px; stroke: Teal; }',
      '.links > .link-line { stroke: red; }',
      '.pill-label { fill: #1e3a8a !important; }',
      '.nodes .node.access .pill-label { fill: red; }',
      '.node * > .pill { stroke: rgb(10, 20, 30); }',
    ].join('\n');

    const paint = customPaint(css, 'light', 'svg');
    expect(paint.warnings).toEqual([]);

    // .node.router .node-body (specificity 3) beats .node-body.router (specificity 2) even though earlier
    expect(paint.resolve(['nodes', 'node router', 'node-body router'])).toEqual({
      fill: '#fde68a',
      stroke: '#000000',
    });

    // Direct child > matches .links > .link.backup .link-line, not .links > .link-line
    expect(paint.resolve(['links', 'link backup', 'link-line backup'])).toEqual({
      stroke: '#008080',
      'stroke-dasharray': '4 2',
    });
    expect(paint.resolve(['links', 'wrapper', 'link backup', 'link-line backup'])).toEqual({});

    // !important beats higher specificity normal rule
    expect(paint.resolve(['nodes', 'node access', 'port uplink', 'pill-label uplink'])).toEqual({
      fill: '#1e3a8a',
    });

    // Universal wildcard in ancestor compound matches any intermediate element
    expect(paint.resolve(['nodes', 'node router', 'port uplink', 'pill uplink'])).toEqual({
      stroke: '#0a141e',
    });
  });

  it('handles inheritance and ancestor opacity compositing without leaking raw inherit', () => {
    const css = [
      '.port.unused { opacity: 30%; stroke: #112233; }',
      '.pill.extra { opacity: 50%; fill: inherit; }',
      '.link.fade { opacity: 0.5; stroke-dasharray: 6 3; }',
      '.link-line.solid { stroke-dasharray: none; }',
    ].join('\n');

    const paint = customPaint(css, 'light', 'svg');
    expect(paint.warnings).toEqual([]);

    // stroke inherits from .port.unused; opacity composites 0.3 * 0.5 = 0.15; unresolved fill: inherit is omitted
    expect(paint.resolve(['nodes', 'node router', 'port unused', 'pill extra'])).toEqual({
      stroke: '#112233',
      opacity: '0.15',
    });

    // stroke-dasharray inherits on plain line and resets to none on .solid
    expect(paint.resolve(['links', 'link fade', 'link-line'])).toEqual({
      'stroke-dasharray': '6 3',
      opacity: '0.5',
    });
    expect(paint.resolve(['links', 'link fade', 'link-line solid'])).toEqual({
      'stroke-dasharray': 'none',
      opacity: '0.5',
    });
  });

  it('normalizes colours, opacities, and dasharrays and rejects unsafe or invalid values', () => {
    expect(['#AbC', '#a1b2c3', '#a1b2c3ff', 'rgb(10, 20, 30)', 'rgba(10 20 30 / 1)', 'rgb(100%, 0%, 50%)', 'rebeccapurple'].map(cssColour))
      .toEqual(['#aabbcc', '#a1b2c3', '#a1b2c3', '#0a141e', '#0a141e', '#ff0080', '#663399']);
    expect(['#a1b2c380', 'rgba(1, 2, 3, 0.5)', 'currentcolor', 'var(--x)', 'hsl(0 0% 0%)', 'url(#grad)', 'rgb(1,2,3,)', 'rgb(100%,0,0)'].map(cssColour))
      .toEqual(Array(8).fill(undefined));

    const css = [
      '.pill { fill: transparent; stroke: #0f0; fill-opacity: 150%; stroke-opacity: -20%; opacity: 45%; stroke-dasharray: 2.5px 1.5; --custom: red; }',
      '.node-body { width: 200px; font-size: 18px; transform: scale(2); filter: blur(4px); fill: url(https://secret.example/x.svg#a); stroke-dasharray: 1,,2; }',
    ].join('\n');

    const paint = customPaint(css, 'light', 'svg');
    expect(paint.resolve(['nodes', 'node', 'port', 'pill'])).toEqual({
      fill: 'none',
      stroke: '#00ff00',
      'fill-opacity': '1',
      'stroke-opacity': '0',
      opacity: '0.45',
      'stroke-dasharray': '2.5 1.5',
    });
    expect(paint.resolve(['nodes', 'node', 'node-body'])).toEqual({});
    // Unsafe properties and URLs are warned without leaking raw URL payload
    expect(paint.warnings.length).toBe(6);
    expect(paint.warnings.join('\n')).not.toContain('secret.example');
  });

  it('supports @media light, dark, print, screen, all, and nested @media blocks', () => {
    const css = [
      '.node-body.router { fill: #fde68a; }',
      '@media (prefers-color-scheme: dark) { .node-body.router { fill: #78350f; } }',
      '@media print { .group-box { stroke-dasharray: 2 2; } }',
      '@media screen and (prefers-color-scheme: light), print { .pill { stroke: #111; } }',
      '@media screen { @media (prefers-color-scheme: dark) { .pill { stroke: #eee; } } }',
      '@media print and (prefers-color-scheme: dark) { .pill { fill: red; } }',
      '@media (min-width: 100px) { .pill { fill: blue; } }',
      '@supports (display: grid) { .node-body { stroke-dasharray: 3 2; } }',
      '@layer base;',
    ].join('\n');

    const light = customPaint(css, 'light', 'svg');
    const dark = customPaint(css, 'dark', 'svg');
    const print = customPaint(css, 'print', 'svg');
    const autoSvg = customPaint(css, 'auto', 'svg');
    const classicPng = customPaint(css, 'classic', 'png');

    expect(light.resolve(['nodes', 'node router', 'node-body router'])).toEqual({ fill: '#fde68a' });
    expect(dark.resolve(['nodes', 'node router', 'node-body router'])).toEqual({ fill: '#78350f' });
    expect(print.resolve(['nodes', 'node router', 'node-body router'])).toEqual({ fill: '#fde68a' });
    expect(autoSvg.resolve(['nodes', 'node router', 'node-body router'])).toEqual({ fill: '#fde68a' });
    expect(classicPng.resolve(['nodes', 'node router', 'node-body router'])).toEqual({ fill: '#fde68a' });

    expect(light.resolve(['groups', 'group', 'group-box'])).toEqual({});
    expect(print.resolve(['groups', 'group', 'group-box'])).toEqual({ 'stroke-dasharray': '2 2' });

    expect(light.resolve(['nodes', 'node', 'port', 'pill'])).toEqual({ stroke: '#111111' });
    expect(dark.resolve(['nodes', 'node', 'port', 'pill'])).toEqual({ stroke: '#eeeeee' });
    expect(print.resolve(['nodes', 'node', 'port', 'pill'])).toEqual({ stroke: '#111111' });

    expect(light.warnings).toEqual([
      '@media print and (prefers-color-scheme: dark) (matches no mode)',
      '@media (min-width: 100px)',
      '@supports (display: grid)',
      '@layer base',
    ]);
  });

  it('pairs light and dark colours into light-dark() for drawio auto theme', () => {
    const css = [
      '.node-body.router { fill: #fde68a; stroke: #112233; }',
      '@media (prefers-color-scheme: dark) { .node-body.router { fill: #78350f; } }',
      '.node-icon { fill: none; }',
      '.overlay-line { stroke: teal; stroke-opacity: 50%; stroke-dasharray: 4 2; }',
      '@media (prefers-color-scheme: dark) { .overlay-line { stroke-opacity: 0.8; } }',
    ].join('\n');

    const drawioAuto = customPaint(css, 'auto', 'drawio');
    expect(drawioAuto.resolve(['nodes', 'node router', 'node-body router'])).toEqual({
      fill: 'light-dark(#fde68a,#78350f)',
      stroke: 'light-dark(#112233,#112233)',
    });
    expect(drawioAuto.resolve(['nodes', 'node', 'node-icon'])).toEqual({ fill: 'none' });
    expect(drawioAuto.resolve(['overlay-links', 'link', 'overlay-line'])).toEqual({
      stroke: 'light-dark(#008080,#008080)',
      'stroke-opacity': '0.5',
      'stroke-dasharray': '4 2',
    });
    expect(drawioAuto.warnings.some(w => w.includes('stroke-opacity: 0.8'))).toBe(true);

    // An explicit drawio dark theme pairs each colour with itself, so draw.io does not invert it in a dark UI
    const drawioDark = customPaint(css, 'dark', 'drawio');
    expect(drawioDark.resolve(['nodes', 'node router', 'node-body router'])).toEqual({
      fill: 'light-dark(#78350f,#78350f)',
      stroke: 'light-dark(#112233,#112233)',
    });
    expect(drawioDark.resolve(['overlay-links', 'link', 'overlay-line'])).toEqual({
      stroke: 'light-dark(#008080,#008080)',
      'stroke-opacity': '0.8',
      'stroke-dasharray': '4 2',
    });
  });

  it('refuses unsupported selectors, nested rules, and malformed CSS without throwing', () => {
    const css = [
      '* { fill: red; }',
      '.node * { fill: red; }',
      '.pill:hover, rect.pill, #id.pill, .pill[data-a] { fill: #000; }',
      '.node-body { fill: #abcdef; .nested { stroke: red; } }',
      '/* comment with } { */ .link-line.ok { stroke: blue; }',
      '.quoted::after { content: "}"; fill: red; }',
    ].join('\n');

    const paint = customPaint(css, 'light', 'svg');
    expect(paint.resolve(['nodes', 'node', 'node-body'])).toEqual({ fill: '#abcdef' });
    expect(paint.resolve(['links', 'link', 'link-line ok'])).toEqual({ stroke: '#0000ff' });
    expect(paint.warnings).toEqual(expect.arrayContaining([
      '* { … }',
      '.node * { … }',
      '.pill:hover { … }',
      'rect.pill { … }',
      '#id.pill { … }',
      '.pill[data-a] { … }',
      '.node-body { .nested { … } }',
      '.quoted::after { content: "}" }',
      '.quoted::after { … }',
    ]));

    for (const broken of ['.a { fill: red', '.a { fill: "unterminated', '/* unterminated', '} .a { fill: red }']) {
      const res = customPaint(broken, 'light', 'svg');
      expect(res.warnings).toContain('the whole css: block (malformed)');
      expect(res.resolve(['a'])).toEqual({});
    }
  });

  it('resolves all supported rules from public goldens/synthetic/drawio-author-css.yaml', () => {
    const doc = parse(readFileSync(join(ROOT, 'goldens/synthetic/drawio-author-css.yaml'), 'utf8'));
    expect(doc.css).toBeDefined();

    const drawioAuto = customPaint(doc.css, 'auto', 'drawio');
    expect(drawioAuto.resolve(['nodes', 'node router', 'node-body router'])).toEqual({
      fill: 'light-dark(#fde68a,#78350f)',
    });
    expect(drawioAuto.resolve(['nodes', 'node access', 'port uplink', 'pill uplink'])).toEqual({
      stroke: 'light-dark(#b91c1c,#b91c1c)',
    });
    expect(drawioAuto.resolve(['links', 'link backup', 'link-line backup'])).toEqual({
      'stroke-dasharray': '6 3',
    });
    expect(drawioAuto.resolve(['nodes', 'node router', 'port downlink', 'pill-label downlink'])).toEqual({
      fill: 'light-dark(#1e3a8a,#1e3a8a)',
    });
    expect(drawioAuto.resolve(['labels', 'link-label'])).toEqual({
      fill: 'light-dark(#1e40af,#1e40af)',
    });
    expect(drawioAuto.resolve(['overlay-links', 'link flow', 'overlay-line flow'])).toEqual({
      stroke: 'light-dark(#008080,#008080)',
      'stroke-opacity': '0.5',
    });
    expect(drawioAuto.resolve(['nodes', 'node router', 'port mgmt unused', 'pill mgmt unused'])).toEqual({
      opacity: '0.3',
    });
    expect(drawioAuto.resolve(['nodes', 'node router', 'node-icon'])).toEqual({
      fill: 'none',
    });
    expect(drawioAuto.warnings).toEqual([
      '.node-icon { stroke-linecap: square }',
      '.pill:hover { … }',
      '@supports (display: grid)',
    ]);

    const printSvg = customPaint(doc.css, 'print', 'svg');
    expect(printSvg.resolve(['groups', 'group', 'group-box'])).toEqual({
      'stroke-dasharray': '2 2',
    });
  });
});
