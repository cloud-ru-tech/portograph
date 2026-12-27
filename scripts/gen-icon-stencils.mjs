#!/usr/bin/env node
/**
 * Generate `src/render/icon-stencil.ts` from `NETWORK_ICON_PATHS`, `ICON_TILE` and `handIconTile` in `src/render/icons.ts`.
 * Run directly with Node 26 (no npm needed): `node scripts/gen-icon-stencils.mjs`.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { ICON_TILE, NETWORK_ICON_PATHS, handIconTile, iconPath } from '../src/render/icons.ts';

/**
 * Outer stencil stroke width on `<shape>`. draw.io's `getSvgScreenOffset` and `getSvgShapeOffset`
 * shift a shape by 0.5 output px when `Math.max(1, Math.round(outerWidth * scale))` is odd.
 * `8` keeps the product even across 0.5, 0.75, 1, 1.25, 1.5, 2 and 3 (products 4, 6, 8, 10, 12,
 * 16, 24). The foreground `<strokewidth>` sets the actual painted glyph stroke width. Cell bounds, the
 * selection box and the size of an export of the desktop app do not depend on this outer attribute.
 * The cropped SVG export of the editor can be 1 px smaller than with an odd product, which adds the shift.
 */
export const OUTER_STROKE_WIDTH = 8;

const fmt = value => String(Math.round(value * 10000) / 10000);

/** Convert a 24-unit SVG icon path (`M m L l H h V v A a Z z`) to draw.io stencil path elements in tile space. */
export function svgPathToStencilCommands(d, tile = ICON_TILE) {
  let i = 0;
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let cmd = '';
  const out = [];
  const coord = value => fmt(tile.inset + tile.scale * value);
  const skip = () => {
    while (i < d.length && /[\s,]/.test(d[i])) i++;
  };
  const readNumber = () => {
    skip();
    const match = /^[+-]?(?:\d+\.\d*|\.\d+|\d+)(?:e[+-]?\d+)?/i.exec(d.slice(i));
    if (!match) throw new Error(`Expected number at offset ${i} in icon path`);
    i += match[0].length;
    return Number(match[0]);
  };
  // Arc flags in SVG paths may be glued without separators (e.g. `109` -> large=1, sweep=0, x=9).
  const readFlag = () => {
    skip();
    const ch = d[i];
    if (ch !== '0' && ch !== '1') throw new Error(`Expected arc flag at offset ${i} in icon path`);
    i++;
    return Number(ch);
  };
  while (true) {
    skip();
    if (i >= d.length) break;
    if (/[a-zA-Z]/.test(d[i])) cmd = d[i++];
    if (!cmd) throw new Error(`Expected path command at offset ${i} in icon path`);
    const relative = cmd === cmd.toLowerCase();
    const bx = relative ? x : 0;
    const by = relative ? y : 0;
    switch (cmd.toUpperCase()) {
      case 'M':
        x = bx + readNumber();
        y = by + readNumber();
        sx = x;
        sy = y;
        out.push(`<move x="${coord(x)}" y="${coord(y)}"/>`);
        cmd = relative ? 'l' : 'L';
        break;
      case 'L':
        x = bx + readNumber();
        y = by + readNumber();
        out.push(`<line x="${coord(x)}" y="${coord(y)}"/>`);
        break;
      case 'H':
        x = bx + readNumber();
        out.push(`<line x="${coord(x)}" y="${coord(y)}"/>`);
        break;
      case 'V':
        y = by + readNumber();
        out.push(`<line x="${coord(x)}" y="${coord(y)}"/>`);
        break;
      case 'A': {
        const rx = readNumber();
        const ry = readNumber();
        const rot = readNumber();
        const large = readFlag();
        const sweep = readFlag();
        x = bx + readNumber();
        y = by + readNumber();
        out.push(
          `<arc rx="${fmt(rx * tile.scale)}" ry="${fmt(ry * tile.scale)}" x-axis-rotation="${fmt(rot)}" large-arc-flag="${large}" sweep-flag="${sweep}" x="${coord(x)}" y="${coord(y)}"/>`,
        );
        break;
      }
      case 'Z':
        x = sx;
        y = sy;
        out.push('<close/>');
        // Clear the active command so trailing non-command data throws instead of re-emitting close (R4, R6).
        cmd = '';
        break;
      default:
        throw new Error(`Unsupported SVG path command ${cmd}`);
    }
  }
  return out.join('');
}

/**
 * How each table draws the icons: the SVG of an automatic drawing and that of a hand layout have other tiles and strokes.
 * An SVG path without `stroke-linejoin` has miter joins with a limit of 4, and draw.io has a limit of 10.
 */
const ROUND = '<linejoin join="round"/>', MITER = '<linejoin join="miter"/><miterlimit limit="4"/>';
export const STENCIL_SETS = {
  butt: { tile: ICON_TILE, pen: ROUND },
  round: { tile: ICON_TILE, pen: `<linecap cap="round"/>${ROUND}` },
  hand: { tile: handIconTile(24), pen: MITER },
  handLegend: { tile: handIconTile(18), pen: MITER },
};

/** The uncompressed draw.io stencil XML for one profile icon in one of the `STENCIL_SETS`. */
export function iconStencilXml(icon, set = 'butt') {
  const { tile, pen } = STENCIL_SETS[set];
  const arcPercent = fmt((tile.radius / tile.size) * 100);
  const glyphStroke = fmt(tile.strokeWidth * tile.scale);
  return `<shape name="pg" h="${tile.size}" w="${tile.size}" aspect="fixed" strokewidth="${OUTER_STROKE_WIDTH}">`
    + `<background><roundrect x="0" y="0" w="${tile.size}" h="${tile.size}" arcsize="${arcPercent}"/></background>`
    + `<foreground><fill/><strokewidth width="${glyphStroke}"/>${pen}`
    + `<path>${svgPathToStencilCommands(iconPath(icon), tile)}</path><stroke/></foreground></shape>`;
}

const encode = xml => deflateRawSync(Buffer.from(xml, 'utf8'), { level: 9 }).toString('base64');

/** Render the full checked-in TypeScript source for `src/render/icon-stencil.ts`. */
export function renderIconStencilModule() {
  const keys = Object.keys(NETWORK_ICON_PATHS);
  const table = set => keys.map(key => `  ${key}: '${encode(iconStencilXml(key, set))}',`).join('\n');
  return `/**
 * Native draw.io vector stencils for the profile icons in \`src/render/icons.ts\`.
 *
 * Generated by \`node scripts/gen-icon-stencils.mjs\` from \`NETWORK_ICON_PATHS\`, \`ICON_TILE\` and \`handIconTile\`.
 * In an automatic drawing node icons use butt caps and legend swatches use round caps, matching the SVG renderers. The
 * icons of a hand layout have the smaller corners and the larger glyph of its SVG.
 * Outer \`strokewidth="${OUTER_STROKE_WIDTH}"\` keeps draw.io's scaled parity even (0 px screen offset) at
 * 0.5x, 0.75x, 1x, 1.25x, 1.5x, 2x and 3x. It does not change the painted glyph stroke or the cell bounds.
 *
 * \`test/auto-icon-stencil.test.ts\` inflates every entry and fails if it differs from the generator output.
 */

/** The tables: \`butt\` and \`round\` for an automatic drawing, \`hand\` and \`handLegend\` for a hand layout. */
export type StencilSet = 'butt' | 'round' | 'hand' | 'handLegend';

/** Precomputed raw-deflated base64 stencils for node icons (butt line caps). */
export const ICON_STENCILS: Readonly<Record<string, string>> = {
${table('butt')}
};

/** Precomputed raw-deflated base64 stencils for legend symbol swatches (round line caps). */
export const LEGEND_ICON_STENCILS: Readonly<Record<string, string>> = {
${table('round')}
};

/** Precomputed raw-deflated base64 stencils for the node icons of a hand layout. */
export const HAND_ICON_STENCILS: Readonly<Record<string, string>> = {
${table('hand')}
};

/** Precomputed raw-deflated base64 stencils for the legend of a hand layout. */
export const HAND_LEGEND_ICON_STENCILS: Readonly<Record<string, string>> = {
${table('handLegend')}
};
const TABLES = { butt: ICON_STENCILS, round: LEGEND_ICON_STENCILS, hand: HAND_ICON_STENCILS, handLegend: HAND_LEGEND_ICON_STENCILS };

/** The draw.io \`shape\` style value for a profile icon, falling back to \`default\` for unknown names. */
export const iconStencilShape = (icon: string, set: StencilSet = 'butt'): string => {
  const table = TABLES[set];
  return \`stencil(\${table[Object.hasOwn(table, icon) ? icon : 'default']!})\`;
};

/** The draw.io style keys for a native vector profile icon (fill = tile, stroke = glyph). */
export const profileIconStyle = (icon: string, fill: string, glyph: string, set: StencilSet = 'butt') => ({
  shape: iconStencilShape(icon, set),
  fillColor: fill,
  strokeColor: glyph,
  aspect: 'fixed',
  points: '[]',
}) as const;
`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = resolve(import.meta.dirname, '..', 'src', 'render', 'icon-stencil.ts');
  writeFileSync(target, renderIconStencilModule(), 'utf8');
  console.log(`gen-icon-stencils: wrote ${target}`);
}
