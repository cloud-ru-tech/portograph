import { Resvg } from '@resvg/resvg-js';
import { describe, expect, it } from 'vitest';
import { NETWORK_ICON_PATHS, iconPath } from '../src/render/icons.js';

const DEVICES = ['router', 'switch', 'server'] as const;

/** The alpha mask of one glyph, stroked as the card tile draws it, at `size` px for the 24-unit grid. */
function mask(d: string, size: number, pad = 0): Uint8Array {
  const total = size + 2 * pad;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="${total}">`
    + `<path d="${d}" transform="translate(${pad} ${pad}) scale(${size / 24})" fill="none" stroke="#000" stroke-width="1.7" stroke-linejoin="round"/></svg>`;
  const rgba = new Resvg(svg).render().pixels;
  return Uint8Array.from({ length: total * total }, (_, i) => rgba[i * 4 + 3]!);
}

/** Share of the union of ink where exactly one of two glyphs has ink. */
function difference(a: Uint8Array, b: Uint8Array): number {
  let union = 0, only = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]! > 96, y = b[i]! > 96;
    if (x || y) union++;
    if (x !== y) only++;
  }
  return only / union;
}

describe('network icon glyphs', () => {
  it('keeps the icon ids that inputs, the legend and the Cisco export name', () => {
    expect(Object.keys(NETWORK_ICON_PATHS)).toEqual(['router', 'switch', 'server', 'cloud', 'default']);
    expect(iconPath('no-such-icon')).toBe(NETWORK_ICON_PATHS.default);
  });

  it('draws every glyph inside its 24-unit grid', () => {
    for (const [name, d] of Object.entries(NETWORK_ICON_PATHS)) {
      // 24 px glyph on a 32 px canvas: ink may reach half the stroke past the grid, never more.
      const alpha = mask(d, 24, 4);
      const outside = alpha.filter((value, i) => {
        const x = i % 32, y = Math.floor(i / 32);
        return value > 0 && (x < 3 || x >= 29 || y < 3 || y >= 29);
      });
      expect(outside.length, name).toBe(0);
    }
  });

  // A 16 px card tile draws a 12 px glyph and the legend a 9 px one. The device glyphs must differ there.
  // The previous stacked-bar glyphs scored 0.47 to 0.48 on two pairs; these score 0.76 or more.
  it.each([12, 9])('keeps router, switch and server apart at a %i px glyph', size => {
    const masks = DEVICES.map(name => mask(NETWORK_ICON_PATHS[name]!, size));
    for (let i = 0; i < masks.length; i++) for (let j = i + 1; j < masks.length; j++) {
      expect(difference(masks[i]!, masks[j]!), `${DEVICES[i]} / ${DEVICES[j]}`).toBeGreaterThan(0.7);
    }
  });

  it('gives each device a silhouette of its own: round router, open switch arrows, upright server chassis', () => {
    const alpha = mask(NETWORK_ICON_PATHS.router!, 24, 0);
    const ink = (x: number, y: number) => alpha[y * 24 + x]! > 96;
    // The router's round body leaves the tile corners clear and touches the middle of each edge.
    expect([ink(1, 1), ink(22, 1), ink(1, 22), ink(22, 22)]).toEqual([false, false, false, false]);
    expect([ink(12, 2), ink(2, 12), ink(21, 12), ink(12, 21)]).toEqual([true, true, true, true]);
    // The switch has no frame: its left and right columns between the arrows stay clear.
    const sw = mask(NETWORK_ICON_PATHS.switch!, 24, 0);
    expect(sw[12 * 24 + 1]! > 96 || sw[12 * 24 + 22]! > 96).toBe(false);
    // The server is taller than wide.
    const server = mask(NETWORK_ICON_PATHS.server!, 24, 0);
    const columns = new Set<number>(), rows = new Set<number>();
    server.forEach((value, i) => { if (value > 96) { columns.add(i % 24); rows.add(Math.floor(i / 24)); } });
    expect(rows.size).toBeGreaterThan(columns.size + 4);
  });
});
