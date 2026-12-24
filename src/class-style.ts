import { LINE_STYLES } from './schema.js';
import type { ClassFields, ClassStyle, InputDocument, Node, Port, TextStyle } from './schema.js';
import { fail, identifier, keys, map, own, put } from './validation.js';

/** The declared `classes` of an input: how one entry is read, and which entry gives a text size to
 * a node or a port (ADR-0032). Every reader of a size asks `textSizes` (CODING_STANDARDS R1). */

/** The limits of an authored text size, in whole px of the drawing. Below 6 px a lower-case letter
 * is about 3 px high and no reader can read it at native size. 72 px is eight times the default
 * port label; a larger name is a picture, not a label. Whole px, because the text fields of the
 * draw.io editor hold whole numbers. */
export const FONT_SIZE = { min: 6, max: 72 } as const;

/** The limits of `minScreenPx`, in CSS px on the screen; a fraction of at most three decimals is allowed, since
 * the reached size is one and the check counts in thousandths.
 * Below 1 px there is no text to ask for. 72 px is the largest authored size, and the picture is never enlarged. */
export const SCREEN_SIZE = { min: 1, max: 72 } as const;

function readTextStyle(value: unknown, path: string): TextStyle {
  const fields = map(value, path);
  keys(fields, ['fontSize', 'minScreenPx'], path);
  if (!fields.size) fail(path, 'Expected fontSize or minScreenPx', 'INVALID_TYPE');
  const style: { fontSize?: number; minScreenPx?: number } = {};
  if (fields.has('fontSize')) {
    const size = fields.get('fontSize');
    if (typeof size !== 'number' || !Number.isInteger(size) || size < FONT_SIZE.min || size > FONT_SIZE.max)
      fail(`${path}.fontSize`, `Expected a whole number of pixels from ${FONT_SIZE.min} to ${FONT_SIZE.max}`, 'INVALID_TYPE');
    style.fontSize = size;
  }
  if (fields.has('minScreenPx')) {
    const size = fields.get('minScreenPx');
    if (typeof size !== 'number' || !(size >= SCREEN_SIZE.min && size <= SCREEN_SIZE.max) || Math.round(size * 1000) / 1000 !== size)
      fail(`${path}.minScreenPx`, `Expected a number of pixels from ${SCREEN_SIZE.min} to ${SCREEN_SIZE.max}, with at most three decimals`, 'INVALID_TYPE');
    style.minScreenPx = size;
  }
  return style as TextStyle;
}

/** Read the root `classes` map. */
export function readClasses(value: unknown): Record<string, ClassStyle> {
  const classes: Record<string, ClassStyle> = {};
  for (const [name, entry] of map(value, '$.classes')) {
    const path = `$.classes.${name}`;
    identifier(name, path);
    // A key such as "2" would move to the front of the map, and the last matching line style would change.
    if (!/^[A-Za-z]/.test(name)) fail(path, 'The name of a declared class must start with a letter', 'BAD_IDENTIFIER');
    const fields = map(entry, path);
    keys(fields, ['line', 'title', 'portLabel'], path);
    if (!fields.size) fail(path, 'Expected line, title or portLabel', 'INVALID_TYPE');
    const style: ClassFields = {};
    if (fields.has('line')) {
      const line = LINE_STYLES.find(known => known === fields.get('line'));
      if (line === undefined) fail(`${path}.line`, `Expected ${LINE_STYLES.join(', ')}`, 'INVALID_TYPE');
      style.line = line;
    }
    if (fields.has('title')) style.title = readTextStyle(fields.get('title'), `${path}.title`);
    if (fields.has('portLabel')) style.portLabel = readTextStyle(fields.get('portLabel'), `${path}.portLabel`);
    put(classes, name, style as ClassStyle);
  }
  return classes;
}

type Classes = Pick<InputDocument, 'classes'>;

/** The value of one field for a class text: the last token whose declared class sets the field wins.
 * The order of the `classes` map has no meaning here, because a saved layout can sort its keys. */
export function classField<T>(doc: Classes, text: string | undefined, read: (style: ClassStyle, name: string) => T | undefined): T | undefined {
  for (const token of (text ?? '').split(/\s+/).reverse()) {
    const style = own(doc.classes, token), value = style && read(style, token);
    if (value !== undefined) return value;
  }
  return undefined;
}

/** The authored text sizes in px. `undefined` means that no class sets one: the default applies.
 * The class of a port wins over the class of its node. */
export function textSizes(doc: Classes) {
  const label = (style: ClassStyle) => style.portLabel?.fontSize;
  return {
    title: (node: Pick<Node, 'class'>) => classField(doc, node.class, style => style.title?.fontSize),
    port: (node: Pick<Node, 'class'>, port: Pick<Port, 'class'>) =>
      classField(doc, port.class, label) ?? classField(doc, node.class, label),
  };
}

/** The `minScreenPx` that holds for a node name or a port label, with the class that sets it. Resolved as
 * `textSizes` resolves `fontSize`: field by field, and the class of a port before the class of its node. */
export function screenSizes(doc: Classes) {
  const pick = (field: 'title' | 'portLabel', text: string | undefined) => classField(doc, text, (style, name) => {
    const min = style[field]?.minScreenPx;
    return min === undefined ? undefined : { name, min };
  });
  return {
    title: (node: Pick<Node, 'class'>) => pick('title', node.class),
    port: (node: Pick<Node, 'class'>, port: Pick<Port, 'class'>) => pick('portLabel', port.class) ?? pick('portLabel', node.class),
  };
}

const declaring = (doc: Classes, field: keyof TextStyle) => Object.entries(doc.classes ?? {})
  .filter(([, style]) => style?.title?.[field] !== undefined || style?.portLabel?.[field] !== undefined).map(([name]) => name);

/** Whether any declared class sets `minScreenPx`, used or not. */
export const hasScreenSizes = (doc: Classes) => declaring(doc, 'minScreenPx').length > 0;

/** Whether any declared class sets a text size. `minScreenPx` is not a size: it never changes a drawing. */
export const hasTextSizes = (doc: Classes) => declaring(doc, 'fontSize').length > 0;

/** The one warning of the hand layout commands: their fonts are fixed, and they make no `minScreenPx` check.
 * Absent without sizes and without `sheet.viewport`. */
export function sizesNotApplied(doc: Classes & Pick<InputDocument, 'sheet'>) {
  const names = Object.entries(doc.classes ?? {}).filter(([, style]) => style?.title || style?.portLabel).map(([name]) => name);
  const parts = [
    ...(names.length ? [`the text sizes of the input classes ${names.join(', ')}`] : []),
    ...(doc.sheet?.viewport ? ['sheet.viewport'] : []),
  ];
  if (!parts.length) return undefined;
  return { severity: 'warning', code: 'size-not-applied', path: names.length ? '$.classes' : '$.sheet.viewport',
    message: `${parts.join(' and ')} ${names.length ? 'are' : 'is'} not applied: a hand layout has fixed fonts` } as const;
}
