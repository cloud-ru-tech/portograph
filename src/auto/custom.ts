/**
 * Deterministic, browser-safe author CSS paint resolver for automatic renderers.
 *
 * Parses a safe subset of CSS (class selectors with descendant/child combinators,
 * `@media` queries for `all`/`screen`/`print` and `prefers-color-scheme: light|dark`,
 * `!important`, and the six paint properties `fill`, `stroke`, `fill-opacity`,
 * `stroke-opacity`, `opacity`, `stroke-dasharray`) without external dependencies or
 * Node builtins. Geometry, URLs, `var()`, pseudo-classes, nested rules, and unknown
 * properties or at-rules are refused and reported in `warnings`.
 */
import type { AutoTheme } from './snack.js';
import { drawioColour } from '../render/drawio-colour.js';

export type CustomTarget = 'svg' | 'drawio' | 'png';
export interface CustomPaint {
  warnings: string[];
  resolve(path: readonly string[]): Record<string, string>;
}

type ThemeMode = 'light' | 'dark' | 'print';
const MODES: readonly ThemeMode[] = ['light', 'dark', 'print'];

interface Compound {
  readonly classes: readonly string[];
  readonly child: boolean;
}

interface PaintRule {
  readonly subject: readonly string[];
  readonly context: readonly Compound[];
  readonly specificity: number;
  readonly modes?: readonly ThemeMode[];
  readonly important?: true;
  readonly declarations: readonly (readonly [string, string])[];
  readonly source: string;
}

const COLOUR_PROPERTIES = new Set(['fill', 'stroke']);
const OPACITY_PROPERTIES = new Set(['fill-opacity', 'stroke-opacity', 'opacity']);
const INHERITED = new Set(['fill', 'fill-opacity', 'stroke', 'stroke-opacity', 'stroke-dasharray']);
const IDENT = /^-?[_a-zA-Z][_a-zA-Z0-9-]*$/;
const HEX_COLOUR = /^#[0-9a-f]{6}$/;

/** Linear-time unsigned and signed CSS numbers (R4). */
const UNSIGNED = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
const NUMBER = `[+-]?${UNSIGNED}(?:e[+-]?\\d+)?`;
const NUM_RE = new RegExp(`^${NUMBER}$`);
const PCT_RE = new RegExp(`^${NUMBER}%$`);
const OPACITY_RE = new RegExp(`^(${NUMBER})(%?)$`);
const DASH_LEN_RE = new RegExp(`^${UNSIGNED}(?:px)?$`);

/** Strip raw `url(...)` payloads from warnings so untrusted URLs are never echoed. */
function sanitizeWarning(text: string): string {
  return text.replace(/url\s*\([^)]*\)/gi, 'url(...)').replace(/\s+/g, ' ').trim();
}

/**
 * Strip comments and build a same-length structural mask where characters inside
 * quoted strings or after backslash escapes are replaced with `x`.
 */
function lex(source: string): { text: string; mask: string; malformed: boolean } {
  let text = '', mask = '', quote = '';
  let malformed = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === '\\') {
      const pair = source.slice(i, i + 2);
      text += pair;
      mask += 'x'.repeat(pair.length);
      i++;
      continue;
    }
    if (quote) {
      text += c;
      mask += 'x';
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      text += c;
      mask += 'x';
      continue;
    }
    if (c === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end < 0) {
        malformed = true;
        break;
      }
      i = end + 1;
      text += ' ';
      mask += ' ';
      continue;
    }
    text += c;
    mask += c;
  }
  if (quote) malformed = true;
  return { text, mask, malformed };
}

/** Split `text.slice(start, end)` on `sep` where `mask` is at paren depth 0. */
function splitTopLevel(text: string, mask: string, start: number, end: number, sep: string): string[] {
  const parts: string[] = [];
  let from = start, parens = 0;
  for (let i = start; i < end; i++) {
    const m = mask[i];
    if (m === '(') parens++;
    else if (m === ')' && parens > 0) parens--;
    else if (m === sep && parens === 0) {
      parts.push(text.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(text.slice(from, end));
  return parts;
}

/** Find matching `}` for `{` at `open` using `mask`, or -1 if unbalanced. */
function matchBrace(mask: string, open: number, limit: number): number {
  let depth = 1;
  for (let i = open + 1; i < limit; i++) {
    const m = mask[i];
    if (m === '{') depth++;
    else if (m === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** The theme modes one `@media` query list matches, or `undefined` if outside the supported subset. */
function mediaModes(params: string): ThemeMode[] | undefined {
  const modes = new Set<ThemeMode>();
  for (const query of params.toLowerCase().split(',').map(item => item.trim().replace(/\s+/g, ' '))) {
    const match = /^(?:(?:only )?(all|screen|print))?(?: and )?(?:\( ?prefers-color-scheme ?: ?(light|dark) ?\))?$/.exec(query);
    if (match === null || (match[1] === undefined && match[2] === undefined)
      || (match[1] !== undefined && match[2] !== undefined && !/ and /.test(query))) return undefined;
    const media: readonly ThemeMode[] = match[1] === 'print' ? ['print'] : match[1] === 'screen' ? ['light', 'dark'] : MODES;
    const scheme: readonly ThemeMode[] = match[2] === 'dark' ? ['dark'] : match[2] === 'light' ? ['light', 'print'] : MODES;
    for (const mode of media) if (scheme.includes(mode)) modes.add(mode);
  }
  return MODES.filter(mode => modes.has(mode));
}

/** Parse one class-based selector with optional descendant/child combinators. */
function parseSelector(selector: string): { subject: readonly string[]; context: readonly Compound[]; specificity: number } | undefined {
  const parts = selector.split(/(>)/).flatMap(piece => piece === '>' ? ['>'] : piece.trim().split(/\s+/).filter(Boolean));
  const compounds: { classes: string[]; child: boolean }[] = [];
  for (const [index, part] of parts.entries()) {
    if (part === '>') {
      const before = compounds[compounds.length - 1];
      if (before === undefined || before.child || index === parts.length - 1) return undefined;
      before.child = true;
      continue;
    }
    const names = part.startsWith('*') ? part.slice(1) : part;
    if (names === '' && part !== '*') return undefined;
    const classes = names === '' ? [] : names.split('.');
    if (classes.shift() !== '' && names !== '') return undefined;
    if (!classes.every(name => IDENT.test(name))) return undefined;
    compounds.push({ classes, child: false });
  }
  const subject = compounds.pop();
  // A subject without a class matches unclassed text spans and glyph paths, which no cell stands for.
  if (subject === undefined || !subject.classes.length) return undefined;
  const specificity = subject.classes.length + compounds.reduce((sum, compound) => sum + compound.classes.length, 0);
  return { subject: subject.classes, context: compounds, specificity };
}

/** Parse a declaration block inside `{ ... }`, skipping nested blocks with warnings. */
function parseRuleBody(
  selectorsText: string,
  text: string,
  mask: string,
  start: number,
  end: number,
  normal: [string, string][],
  important: [string, string][],
  warnings: string[],
): boolean {
  let pos = start;
  while (pos < end) {
    while (pos < end && /\s/.test(text[pos]!)) pos++;
    if (pos >= end) break;
    let semi = -1, open = -1, parens = 0;
    for (let i = pos; i < end; i++) {
      const m = mask[i];
      if (m === '(') parens++;
      else if (m === ')' && parens > 0) parens--;
      else if (parens === 0) {
        if (m === ';') { semi = i; break; }
        if (m === '{') { open = i; break; }
      }
    }
    if (open >= 0) {
      const close = matchBrace(mask, open, end);
      if (close < 0) {
        warnings.push('the whole css: block (malformed)');
        return false;
      }
      const nestedPrelude = sanitizeWarning(text.slice(pos, open));
      warnings.push(`${selectorsText} { ${nestedPrelude} { … } }`);
      pos = close + 1;
      continue;
    }
    const declEnd = semi >= 0 ? semi : end;
    const declText = text.slice(pos, declEnd);
    const declMask = mask.slice(pos, declEnd);
    pos = semi >= 0 ? semi + 1 : end;
    if (!declText.trim()) continue;
    let colon = -1, p = 0;
    for (let i = 0; i < declMask.length; i++) {
      const m = declMask[i];
      if (m === '(') p++;
      else if (m === ')' && p > 0) p--;
      else if (m === ':' && p === 0) { colon = i; break; }
    }
    if (colon < 0) {
      warnings.push(`${selectorsText} { ${sanitizeWarning(declText)} }`);
      continue;
    }
    const property = declText.slice(0, colon).trim().toLowerCase();
    if (property.startsWith('--')) continue;
    const rawValueWithPriority = declText.slice(colon + 1).trim();
    const impMatch = /\s*!\s*important\s*$/i.exec(rawValueWithPriority);
    const isImportant = impMatch !== null;
    const rawValue = isImportant ? rawValueWithPriority.slice(0, impMatch.index).trim() : rawValueWithPriority;
    const normalized = paintValue(property, rawValue);
    if (normalized === undefined) {
      warnings.push(`${selectorsText} { ${property}: ${sanitizeWarning(rawValue)}${isImportant ? ' !important' : ''} }`);
      continue;
    }
    (isImportant ? important : normal).push([property, normalized]);
  }
  return true;
}

/** Recursively parse top-level rules and `@media` blocks inside `[start, end)`. */
function parseBlock(
  text: string,
  mask: string,
  start: number,
  end: number,
  modes: readonly ThemeMode[],
  rules: PaintRule[],
  warnings: string[],
  depth=0,
): boolean {
  if(depth>32) { warnings.push('CSS media nesting exceeds 32 levels'); return false; }
  let pos = start;
  while (pos < end) {
    while (pos < end && /\s/.test(text[pos]!)) pos++;
    if (pos >= end) break;
    if (mask[pos] === '}') {
      warnings.push('the whole css: block (malformed)');
      return false;
    }
    let semi = -1, open = -1, parens = 0;
    for (let i = pos; i < end; i++) {
      const m = mask[i];
      if (m === '(') parens++;
      else if (m === ')' && parens > 0) parens--;
      else if (parens === 0) {
        if (m === ';') { semi = i; break; }
        if (m === '{') { open = i; break; }
      }
    }
    if (semi >= 0 && (open < 0 || semi < open)) {
      const stmt = sanitizeWarning(text.slice(pos, semi));
      if (stmt) warnings.push(stmt);
      pos = semi + 1;
      continue;
    }
    if (open < 0) {
      warnings.push('the whole css: block (malformed)');
      return false;
    }
    const close = matchBrace(mask, open, end);
    if (close < 0) {
      warnings.push('the whole css: block (malformed)');
      return false;
    }
    const preludeStart = pos;
    const prelude = text.slice(preludeStart, open).trim();
    const bodyStart = open + 1;
    const bodyEnd = close;
    pos = close + 1;
    if (prelude.startsWith('@')) {
      const space = /\s/.exec(prelude);
      const name = (space ? prelude.slice(1, space.index) : prelude.slice(1)).toLowerCase();
      const params = space ? prelude.slice(space.index).trim() : '';
      if (name !== 'media') {
        warnings.push(sanitizeWarning(`@${name}${params ? ` ${params}` : ''}`));
        continue;
      }
      const media = mediaModes(params);
      if (media === undefined) {
        warnings.push(sanitizeWarning(`@media ${params}`));
        continue;
      }
      const next = modes.filter(mode => media.includes(mode));
      if (!next.length) {
        warnings.push(sanitizeWarning(`@media ${params} (matches no mode)`));
        continue;
      }
      if (!parseBlock(text, mask, bodyStart, bodyEnd, next, rules, warnings,depth+1)) return false;
      continue;
    }
    const selectors = splitTopLevel(text, mask, preludeStart, open, ',')
      .map(s => s.trim())
      .filter(Boolean);
    if (!selectors.length) {
      warnings.push('{ … }');
      continue;
    }
    const selectorsText = sanitizeWarning(selectors.join(', '));
    const normal: [string, string][] = [];
    const important: [string, string][] = [];
    if (!parseRuleBody(selectorsText, text, mask, bodyStart, bodyEnd, normal, important, warnings)) return false;
    if (!modes.length || (!normal.length && !important.length)) continue;
    for (const selector of selectors) {
      const parsed = parseSelector(selector);
      if (parsed === undefined) {
        warnings.push(`${sanitizeWarning(selector)} { … }`);
        continue;
      }
      const shared = {
        ...parsed,
        source: selector,
        ...(modes.length < MODES.length ? { modes } : {}),
      };
      if (normal.length) rules.push({ ...shared, declarations: normal });
      if (important.length) rules.push({ ...shared, declarations: important, important: true });
    }
  }
  return true;
}

/** Normalize one safe paint declaration value, or return `undefined` if unsupported. */
function paintValue(property: string, raw: string): string | undefined {
  const value = raw.trim().toLowerCase();
  if (value === 'inherit') {
    return OPACITY_PROPERTIES.has(property) || COLOUR_PROPERTIES.has(property) || property === 'stroke-dasharray'
      ? value
      : undefined;
  }
  if (COLOUR_PROPERTIES.has(property)) return value === 'none' || value === 'transparent' ? 'none' : cssColour(value);
  if (OPACITY_PROPERTIES.has(property)) {
    const match = OPACITY_RE.exec(value);
    if (match === null) return undefined;
    const clamped = Math.min(1, Math.max(0, Number(match[1]) / (match[2] ? 100 : 1)));
    return String(Number(clamped.toPrecision(12)));
  }
  if (property === 'stroke-dasharray') {
    if (value === 'none') return value;
    const items = value.split(',').map(item => item.trim());
    if (items.some(item => item === '')) return undefined;
    const lengths = items.flatMap(item => item.split(/\s+/));
    if (!lengths.every(length => DASH_LEN_RE.test(length))) return undefined;
    return lengths.map(length => String(Number(length.replace(/px$/, '')))).join(' ');
  }
  return undefined;
}

/** Normalize a CSS colour to `#rrggbb`, or `undefined` for forms draw.io cannot pair (alpha < 1, `var()`, `currentColor`, `url()`). */
export function cssColour(raw: string): string | undefined {
  const value = raw.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value)?.[1];
  if (hex !== undefined) {
    const full = hex.length <= 4 ? [...hex].map(digit => digit + digit).join('') : hex;
    return full.length === 8 && !full.endsWith('ff') ? undefined : `#${full.slice(0, 6)}`;
  }
  const rgb = /^rgba?\(([^)]*)\)$/.exec(value)?.[1];
  if (rgb !== undefined) return rgbColour(rgb.trim());
  const named = NAMED.get(value);
  return named === undefined ? undefined : `#${named}`;
}

function rgbColour(args: string): string | undefined {
  const legacy = args.includes(',');
  const [body = '', alpha, ...rest] = legacy ? [args] : args.split('/').map(part => part.trim());
  if (rest.length || alpha === '') return undefined;
  const parts = legacy ? args.split(',').map(part => part.trim()) : body.split(/\s+/).filter(Boolean);
  const channels = parts.slice(0, 3), last = legacy ? parts[3] : alpha;
  if (channels.length !== 3 || (legacy ? parts.length > 4 : parts.length !== 3) || parts.some(part => part === '')) return undefined;
  const kinds = channels.map(part => NUM_RE.test(part) ? 'number' : PCT_RE.test(part) ? 'percent' : undefined);
  if (kinds.includes(undefined) || (legacy && new Set(kinds).size > 1)) return undefined;
  if (last !== undefined && !(NUM_RE.test(last) || PCT_RE.test(last))) return undefined;
  if (last !== undefined && Number(last.replace(/%$/, '')) / (last.endsWith('%') ? 100 : 1) < 1) return undefined;
  const levels = channels.map((part, at) => kinds[at] === 'percent' ? Number(part.slice(0, -1)) / 100 * 255 : Number(part));
  return `#${levels.map(level => Math.round(Math.min(255, Math.max(0, level))).toString(16).padStart(2, '0')).join('')}`;
}

const carries = (names: readonly string[], carried: ReadonlySet<string>): boolean => names.every(name => carried.has(name));

function contextMatches(context: readonly Compound[], carried: readonly ReadonlySet<string>[], at: number): boolean {
  if (!context.length) return true;
  const nearest = context[context.length - 1]!, rest = context.slice(0, -1);
  for (let up = at - 1; up >= 0; up--) {
    if (carries(nearest.classes, carried[up]!) && contextMatches(rest, carried, up)) return true;
    if (nearest.child) return false;
  }
  return false;
}

/** Resolve safe paint properties for one element path in a single mode. */
function resolveMode(rules: readonly PaintRule[], path: readonly string[]): Record<string, string> {
  if (!path.length || !rules.length) return {};
  const carried = path.map(segment => new Set(segment.split(/\s+/).filter(Boolean)));
  const chain: Map<string, string>[] = [];
  let parent = new Map<string, string>();
  for (let at = 0; at < path.length; at++) {
    const applied = rules
      .map((rule, order) => ({ rule, order }))
      .filter(({ rule }) => carries(rule.subject, carried[at]!) && contextMatches(rule.context, carried, at))
      // Last tie-break: sheet order (R3 / CSS cascade).
      .sort((a, b) => Number(a.rule.important === true) - Number(b.rule.important === true)
        || a.rule.specificity - b.rule.specificity || a.order - b.order);
    const own = new Map<string, string>([...parent].filter(([property]) => INHERITED.has(property)));
    for (const { rule } of applied) {
      for (const [property, value] of rule.declarations) {
        if (value !== 'inherit') own.set(property, value);
        else if (parent.has(property)) own.set(property, parent.get(property)!);
        else own.delete(property);
      }
    }
    chain.push(own);
    parent = own;
  }
  const leaf = chain[chain.length - 1]!;
  const result: Record<string, string> = {};
  for (const [property, value] of leaf) {
    if (property !== 'opacity') result[property] = value;
  }
  // Composite ancestor opacity along the path, matching SVG group opacity.
  let opacity: number | undefined;
  for (const element of chain) {
    const factor = element.get('opacity');
    if (factor !== undefined) opacity = (opacity ?? 1) * Number(factor);
  }
  if (opacity !== undefined) result.opacity = String(Number(opacity.toPrecision(12)));
  return result;
}

const isHexColour = (value: string | undefined): value is string => value !== undefined && HEX_COLOUR.test(value);

/** Every class that a selector of a rule of `css` names, in any theme. Empty when the resolver refuses the whole block. */
export function cssClassNames(css: string | undefined): Set<string> {
  const lexed = css === undefined ? undefined : lex(css), rules: PaintRule[] = [];
  if (!lexed || lexed.malformed || !parseBlock(lexed.text, lexed.mask, 0, lexed.text.length, MODES, rules, [])) return new Set();
  return new Set(rules.flatMap(rule => [...rule.subject, ...rule.context.flatMap(part => part.classes)]));
}

/**
 * Build a deterministic paint resolver for author `css` under `theme` and `target`.
 *
 * - For `theme === 'auto'` and `target === 'drawio'`, colours (`fill`, `stroke`) present in
 *   both light and dark modes are paired as `light-dark(<light>,<dark>)` so draw.io does not
 *   invert explicit author colours in dark mode. Non-colour properties keep the light value.
 * - For a fixed theme and `target === 'drawio'`, a hex colour is written as a pair with the same value on both sides
 *   (`drawioColour`), for the same reason.
 * - For `theme === 'auto'` with `svg`/`png`, resolves `'light'` (callers needing adaptive SVG
 *   can invoke `customPaint` separately for `'light'`, `'dark'`, and `'print'`).
 */
export function customPaint(
  css: string | undefined,
  theme: AutoTheme,
  target: CustomTarget,
): CustomPaint {
  if (css === undefined || !css.trim()) return { warnings: [], resolve: () => ({}) };
  const lexed = lex(css);
  if (lexed.malformed) {
    return { warnings: ['the whole css: block (malformed)'], resolve: () => ({}) };
  }
  const allRules: PaintRule[] = [];
  const rawWarnings: string[] = [];
  const ok = parseBlock(lexed.text, lexed.mask, 0, lexed.text.length, MODES, allRules, rawWarnings);
  if (!ok) {
    return { warnings: [...new Set(rawWarnings)], resolve: () => ({}) };
  }

  const adaptiveDrawio = theme === 'auto' && target === 'drawio';
  const rulesFor = (mode: ThemeMode): PaintRule[] =>
    allRules.filter(rule => rule.modes === undefined || rule.modes.includes(mode));

  if (adaptiveDrawio) {
    for (const rule of allRules) {
      if (rule.modes !== undefined && rule.modes.includes('dark') && !rule.modes.includes('light')) {
        for (const [property, value] of rule.declarations) {
          if (!COLOUR_PROPERTIES.has(property)) {
            rawWarnings.push(`${rule.source} { ${property}: ${value} } (dark-only non-colour cannot adapt in drawio auto)`);
          }
        }
      }
    }
  }

  const warnings = [...new Set(rawWarnings)];
  const cache = new Map<string, Record<string, string>>();

  if (adaptiveDrawio) {
    const lightRules = rulesFor('light');
    const darkRules = rulesFor('dark');
    const resolve = (path: readonly string[]): Record<string, string> => {
      const key = path.join('\n');
      const hit = cache.get(key);
      if (hit !== undefined) return { ...hit };
      const light = resolveMode(lightRules, path);
      const dark = resolveMode(darkRules, path);
      const merged: Record<string, string> = {};
      const props = new Set([...Object.keys(light), ...Object.keys(dark)]);
      for (const prop of props) {
        const l = light[prop];
        const d = dark[prop];
        if (COLOUR_PROPERTIES.has(prop)) {
          if (isHexColour(l) && isHexColour(d)) merged[prop] = drawioColour(l, d);
          // A light-only colour stays in a dark scheme (as in the SVG): one value on both sides.
          else if (l !== undefined) merged[prop] = drawioColour(l);
        } else if (l !== undefined) {
          merged[prop] = l;
        }
      }
      cache.set(key, merged);
      return { ...merged };
    };
    return { warnings, resolve };
  }

  const mode: ThemeMode = theme === 'dark' ? 'dark' : theme === 'print' ? 'print' : 'light';
  const modeRules = rulesFor(mode);
  const resolve = (path: readonly string[]): Record<string, string> => {
    const key = path.join('\n');
    const hit = cache.get(key);
    if (hit !== undefined) return { ...hit };
    const resolved = resolveMode(modeRules, path);
    // A fixed theme in draw.io: one colour on both sides, so draw.io does not invert it in a dark UI.
    if (target === 'drawio') for (const prop of COLOUR_PROPERTIES) if (isHexColour(resolved[prop])) resolved[prop] = drawioColour(resolved[prop]);
    cache.set(key, resolved);
    return { ...resolved };
  };
  return { warnings, resolve };
}

/** The CSS named colours (CSS Color Module Level 4, section 6.1). */
const NAMED: ReadonlyMap<string, string> = new Map((''
  + 'aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4 '
  + 'black:000000 blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0 '
  + 'chartreuse:7fff00 chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff '
  + 'darkblue:00008b darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9 '
  + 'darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc darkred:8b0000 '
  + 'darksalmon:e9967a darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f darkslategrey:2f4f4f '
  + 'darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 deepskyblue:00bfff dimgray:696969 dimgrey:696969 '
  + 'dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc '
  + 'ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 gray:808080 green:008000 greenyellow:adff2f grey:808080 '
  + 'honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0 khaki:f0e68c lavender:e6e6fa '
  + 'lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 lightcyan:e0ffff '
  + 'lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90 lightgrey:d3d3d3 lightpink:ffb6c1 lightsalmon:ffa07a '
  + 'lightseagreen:20b2aa lightskyblue:87cefa lightslategray:778899 lightslategrey:778899 lightsteelblue:b0c4de '
  + 'lightyellow:ffffe0 lime:00ff00 limegreen:32cd32 linen:faf0e6 magenta:ff00ff maroon:800000 mediumaquamarine:66cdaa '
  + 'mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371 mediumslateblue:7b68ee '
  + 'mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585 midnightblue:191970 mintcream:f5fffa '
  + 'mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead navy:000080 oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 '
  + 'orange:ffa500 orangered:ff4500 orchid:da70d6 palegoldenrod:eee8aa palegreen:98fb98 paleturquoise:afeeee '
  + 'palevioletred:db7093 papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f pink:ffc0cb plum:dda0dd powderblue:b0e0e6 '
  + 'purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 '
  + 'sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee sienna:a0522d silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd '
  + 'slategray:708090 slategrey:708090 snow:fffafa springgreen:00ff7f steelblue:4682b4 tan:d2b48c teal:008080 '
  + 'thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0 violet:ee82ee wheat:f5deb3 white:ffffff whitesmoke:f5f5f5 '
  + 'yellow:ffff00 yellowgreen:9acd32').split(' ').map(entry => entry.split(':') as [string, string]));
