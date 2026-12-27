/**
 * Native draw.io vector stencils for the profile icons in `src/render/icons.ts`.
 *
 * Each stencil draws the same 24-unit rounded tile and 0.75-scaled stroked glyph as the SVG renderer
 * (`translate(3 3) scale(0.75)` with `stroke-width="1.7"` -> `1.275` in tile coordinates).
 * Setting `strokewidth="2"` on `<shape>` keeps `mxShape.prototype.getSvgScreenOffset` and
 * `mxImageExport.prototype.getSvgShapeOffset` at 0 at 1x and 2x scales (odd values shift the whole
 * stencil by 0.5 px); the foreground `<strokewidth width="1.275"/>` sets the actual glyph stroke.
 *
 * The raw-deflated base64 strings in `ICON_STENCILS` are precomputed so the browser bundle needs no
 * `node:zlib` and no new dependency. `test/auto-icon-stencil.test.ts` inflates every entry and fails
 * if it differs from `iconStencilXml(key)` derived from `NETWORK_ICON_PATHS`.
 */
import { iconPath } from './icons.js';

const TILE_SIZE = 24;
const TILE_ARC_PERCENT = 16.6667;
const GLYPH_INSET = 3;
const GLYPH_SCALE = 0.75;
const GLYPH_STROKE_WIDTH = 1.275;

const fmt = (value: number): string => String(Math.round(value * 10000) / 10000);

/** Convert a 24-unit SVG icon path (`M m L l H h V v A a Z z`) to draw.io stencil path elements in tile space. */
export function svgPathToStencilCommands(d: string): string {
  let i = 0;
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let cmd = '';
  const out: string[] = [];
  const coord = (value: number) => fmt(GLYPH_INSET + GLYPH_SCALE * value);
  const skip = () => {
    while (i < d.length && /[\s,]/.test(d[i]!)) i++;
  };
  const readNumber = (): number => {
    skip();
    const match = /^[+-]?(?:\d+\.\d*|\.\d+|\d+)(?:e[+-]?\d+)?/i.exec(d.slice(i));
    if (!match) throw new Error(`Expected number at offset ${i} in icon path`);
    i += match[0].length;
    return Number(match[0]);
  };
  // Arc flags in SVG paths may be glued without separators (e.g. `109` -> large=1, sweep=0, x=9).
  const readFlag = (): number => {
    skip();
    const ch = d[i];
    if (ch !== '0' && ch !== '1') throw new Error(`Expected arc flag at offset ${i} in icon path`);
    i++;
    return Number(ch);
  };
  while (true) {
    skip();
    if (i >= d.length) break;
    if (/[a-zA-Z]/.test(d[i]!)) cmd = d[i++]!;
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
          `<arc rx="${fmt(rx * GLYPH_SCALE)}" ry="${fmt(ry * GLYPH_SCALE)}" x-axis-rotation="${fmt(rot)}" large-arc-flag="${large}" sweep-flag="${sweep}" x="${coord(x)}" y="${coord(y)}"/>`,
        );
        break;
      }
      case 'Z':
        x = sx;
        y = sy;
        out.push('<close/>');
        break;
      default:
        throw new Error(`Unsupported SVG path command ${cmd}`);
    }
  }
  return out.join('');
}

/** The uncompressed draw.io stencil XML for one profile icon, derived from `src/render/icons.ts`. */
export function iconStencilXml(icon: string): string {
  return `<shape name="pg" h="${TILE_SIZE}" w="${TILE_SIZE}" aspect="fixed" strokewidth="2">`
    + `<background><roundrect x="0" y="0" w="${TILE_SIZE}" h="${TILE_SIZE}" arcsize="${TILE_ARC_PERCENT}"/></background>`
    + `<foreground><fill/><strokewidth width="${GLYPH_STROKE_WIDTH}"/><linejoin join="round"/>`
    + `<path>${svgPathToStencilCommands(iconPath(icon))}</path><stroke/></foreground></shape>`;
}

/** Precomputed raw-deflated base64 stencils for `NETWORK_ICON_PATHS`, verified against `iconStencilXml` in tests. */
export const ICON_STENCILS: Readonly<Record<string, string>> = {
  router: 'tVPNcoMgEH4VZu9iNFHbGfVdqK5KY8RBUk2fvoDEmtgkp15g2d3vx501HRrWI+nYCTPoayBNBuEByDhfbOixUBlUfMISyKCkOOLIS2XaIE8/WHGspTh3ZZ7aS+p2MmWwA3KxpyNytEwWA//WUkFM4zhOwM9Tf01SCYlLzNtW11eixEkHNEwig215h5+Cd8QcGVigyfdMNXl6El9ozBxoZO0EoalpD0TqbGKy8uKCyWMTHzwpFFNcdNZ7y2SNnu73qpbVGq8nMCL27qk7NE3w/p/st9avH/RGwzltAzcHayaiiQPYaIX5Ld2DFrYtZk9f6TxxsKO3ZDv6Qv+xsXuqq6/F8ZMB/FHaP3C2wWxHs604Mn/euXlbzXu9yr79zfIf',
  switch: 'dZFtEoIgEIavwuwBNJxEmwHuQkpKmThoWZ0++dBopv6w8PK8u8tCx1YMEvXiKhkMDaCWQbYHNPsgxkFWE4OTesga0DgZfZGzqieLAadHUV0ao299zakLZsHRg8EO0NOtIVFIK0w1qtdSCpOEEFJAymkaJzlpI7e96rrlPiqKQmmcZEVuvZ3q5VmrHtmFgTNafRBTy+lV36VtJk+y3PVzWD1WxeVHW0nsOfKP2zTP4ezLXCZF0PMYJpG2sofI/4tbtcCVblD+VX4e9hwPK3Ufyd8=',
  server: 'tVRBcoQgEPwKxV0Ua0WtUv9CFJWsKxaY6Ob1AVQiSQ45xAswPc00zRQUqqcTAyN9sBJOHQR9CeMbBMs2UTWxei5hy1fWQKBmKe5s4c1saLAqXmh976R4G5uqsJPUdLCWMILgace90F6WylrxDy2FCSKEpDCsivBcpBWSuTUfBp0/iYJdGqM4TczegY/sVfARmKGEdqPBJzr3VfEQ78wcJkNxYs9zQ26XwXGCUi+hjwekSegQyOe+WAO6chVIMdOZi9HaGqjsWKD5QTvQzkJqYWzaQwxt/fQQJp6sg3F2hapzhXPfr7uHI/HPysQJZ2dZB5MLNL/3th6EYuFX73ObtCyv8x7skzH+ne3wg64BvGXslZ/MRSjfzNnFX8xh31y0tTJG+bUCPxyE29PZHp2Jzy8ytL9F9Qk=',
  cloud: 'jVLbcoQgDP0VJu/etgW3M+q/UI1KlxUHaHX79Q3oOO60D30hhJyck5yhcqOckU3yjjXMA7CxhssrsGUL0s3Y+hp6tWIHzHlrbriozgcYNNW7bG+DNZ9T11QxWIKztYYc2COeO9FOK23r1DdJFSIVQpSQNVV2JumNxeOutKb6SZTt0kV6KXno1WrCD6MmFo4aYmN4n6Ufm+puvjAMQ2I8zlPk6dEWCzzl/LlEEzJLJQHMPmJYE7kql1jjpVdmiltpaQdMCJv0Wg7UTd4siPOeEoIo3tJy574+iR7TXM+CLxEdNLfbf2Tzv2R/bdtq4zAYvbmy+Rnys9lZ/AjNDw==',
  default: 'dZLdcoMgEIVfhdkHWAMqygz6LlRJpDHiqG3SPn0BaUYuvOHv27N7WJDroGZNJvXQDcw3IEMDrADy3Ce1zrrbGrial+6BrNti7/pp+s2HQSs/VHe/LfZr6lsZpsWFk1cDFyA/YYyJYlq1dKv5daUoR855BVkrs2OSq130e23G0fFDURJLU2RV6bWjmfSnNRPxQwNB6M9ntQ2tfNhv7c1QFtwU+NaE0wJz6tJ4JJCKFAr8J6JkKSoxqmiO/JIyd608whornsLdhovJD/Y9qTDnZ6oa2Vm14tSjQF6zs6sl3ehGu2r/CnvL9mb7/fElsvBL2j8=',
};

/** The draw.io `shape` style value for a profile icon, falling back to `default` for unknown names. */
export const iconStencilShape = (icon: string): string =>
  `stencil(${ICON_STENCILS[Object.hasOwn(ICON_STENCILS, icon) ? icon : 'default']!})`;

/** The draw.io style keys for a native vector profile icon (fill = tile, stroke = glyph). */
export const profileIconStyle = (icon: string, fill: string, glyph: string) => ({
  shape: iconStencilShape(icon),
  fillColor: fill,
  strokeColor: glyph,
  aspect: 'fixed',
  points: '[]',
}) as const;
