import { cssClassNames } from './auto/custom.js';
import { CLASS_ICONS } from './node-style.js';
import { NETWORK_LINK_CLASSES, NETWORK_NODE_CLASSES, NETWORK_PORT_ROLES, NETWORK_PORT_STATUS, OVERLAY_CLASSES } from './render/network-theme.js';
import { LABEL_TURNS, LINE_STYLES } from './schema.js';
import type { ClassFields, ClassStyle, InputDocument, Node, Port, PortLabelFields, PortLabelStyle, TextStyle } from './schema.js';
import { fail, identifier, keys, map, own, put } from './validation.js';

/** The declared `classes` of an input: how one entry is read, and which entry gives a text size or a
 * label turn to a node or a port, also a port of a group (ADR-0032, ADR-0033). Every reader asks `textSizes` (CODING_STANDARDS R1). */

/** The limits of an authored text size, in whole px of the drawing. Below 6 px a lower-case letter
 * is about 3 px high and no reader can read it at native size. 72 px is eight times the default
 * port label; a larger name is a picture, not a label. Whole px, because the text fields of the
 * draw.io editor hold whole numbers. */
export const FONT_SIZE = { min: 6, max: 72 } as const;

/** The limits of `minScreenPx`, in CSS px on the screen; a fraction of at most three decimals is allowed, since
 * the reached size is one and the check counts in thousandths.
 * Below 1 px there is no text to ask for. 72 px is the largest authored size, and the picture is never enlarged. */
export const SCREEN_SIZE = { min: 1, max: 72 } as const;

/** The map of a `title` or `portLabel` entry with the two fields that both have, and at least one of `known`. */
function readTextFields(value: unknown, path: string, known: readonly string[]) {
  const fields = map(value, path);
  keys(fields, known, path);
  if (!fields.size) fail(path, `Expected ${known.slice(0, -1).join(', ')} or ${known.at(-1)}`, 'INVALID_TYPE');
  const style: PortLabelFields = {};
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
  return { fields, style };
}

const readTitleStyle = (value: unknown, path: string) => readTextFields(value, path, ['fontSize', 'minScreenPx']).style as TextStyle;

function readPortLabelStyle(value: unknown, path: string): PortLabelStyle {
  const { fields, style } = readTextFields(value, path, ['fontSize', 'minScreenPx', 'turn']);
  if (fields.has('turn')) {
    const turn = LABEL_TURNS.find(known => known === fields.get('turn'));
    if (turn === undefined) fail(`${path}.turn`, `Expected ${LABEL_TURNS.join(', ')}`, 'INVALID_TYPE');
    style.turn = turn;
  }
  return style as PortLabelStyle;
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
    if (fields.has('title')) style.title = readTitleStyle(fields.get('title'), `${path}.title`);
    if (fields.has('portLabel')) style.portLabel = readPortLabelStyle(fields.get('portLabel'), `${path}.portLabel`);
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

/** The authored text sizes in px, and the turn of a port label. `undefined` means that no class sets
 * one: the default applies. The class of a port wins over the class of its owner, a node or a group (ADR-0033),
 * field by field. A title size is for nodes only: a group title keeps its size. */
export function textSizes(doc: Classes) {
  const ofPort = <K extends keyof PortLabelStyle>(field: K) => (owner: Pick<Node, 'class'>, port: Pick<Port, 'class'>) => {
    const read = (style: ClassStyle) => style.portLabel?.[field];
    return classField(doc, port.class, read) ?? classField(doc, owner.class, read);
  };
  return {
    title: (node: Pick<Node, 'class'>) => classField(doc, node.class, style => style.title?.fontSize),
    port: ofPort('fontSize'),
    turn: ofPort('turn'),
  };
}

/** The `minScreenPx` that holds for a node name or a port label, with the class that sets it. Resolved as
 * `textSizes` resolves `fontSize`: field by field, and the class of a port before the class of its owner. */
export function screenSizes(doc: Classes) {
  const pick = (field: 'title' | 'portLabel', text: string | undefined) => classField(doc, text, (style, name) => {
    const min = style[field]?.minScreenPx;
    return min === undefined ? undefined : { name, min };
  });
  return {
    title: (node: Pick<Node, 'class'>) => pick('title', node.class),
    port: (owner: Pick<Node, 'class'>, port: Pick<Port, 'class'>) => pick('portLabel', port.class) ?? pick('portLabel', owner.class),
  };
}

/** The class names that have a look or a meaning of their own, whatever an input declares for them. */
const BUILT_IN = new Set([
  ...[NETWORK_NODE_CLASSES, NETWORK_LINK_CLASSES, NETWORK_PORT_ROLES, NETWORK_PORT_STATUS].flatMap(table => table.map(([name]) => name as string)),
  ...Object.keys(CLASS_ICONS), ...OVERLAY_CLASSES,
]);

/** A class text as the legends, `pg-symbol` and the hand layout paint read it. A declared class that sets only
 * text changes no symbol, so its token drops out; built-in classes and classes that `css` names stay. An input
 * with such a class gets the tokens joined by one space, so that two spellings are one row; any other input gets
 * the text as written. `undefined` when no token stays. */
export function legendClasses(doc: Classes & Pick<InputDocument, 'css'>) {
  const declared = Object.entries(doc.classes ?? {}).flatMap(([name, style]) => style && style.line === undefined && !BUILT_IN.has(name) ? [name] : []);
  const painted = declared.length ? cssClassNames(doc.css) : new Set<string>();
  const textOnly = new Set(declared.filter(name => !painted.has(name)));
  return (text: string | undefined): string | undefined => {
    if (text === undefined || !textOnly.size) return text;
    return text.split(/\s+/).filter(name => name && !textOnly.has(name)).join(' ') || undefined;
  };
}

const setBy = (doc: Classes, field: (style: ClassStyle) => unknown) => Object.entries(doc.classes ?? {})
  .filter(([, style]) => style && field(style) !== undefined).map(([name]) => name);
const size = (style: ClassStyle) => style.title?.fontSize ?? style.portLabel?.fontSize;
const turn = (style: ClassStyle) => style.portLabel?.turn;
const minimum = (style: ClassStyle) => style.title?.minScreenPx ?? style.portLabel?.minScreenPx;

/** Whether any declared class sets `minScreenPx`, used or not. */
export const hasScreenSizes = (doc: Classes) => setBy(doc, minimum).length > 0;

/** Whether any declared class sets a text size or a label turn. `minScreenPx` is neither: it never changes a drawing. */
export const hasNameStyles = (doc: Classes) => setBy(doc, style => size(style) ?? turn(style)).length > 0;

/** Hand node fonts stay fixed. Group ports apply their own class fields.
 * A class shared with a node must still warn for that node. */
export function sizesNotApplied(doc: Classes & Pick<InputDocument, 'sheet'> & Partial<Pick<InputDocument, 'groups' | 'nodes'>>) {
  const tokens = (item: { class?: string }) => item.class?.split(/\s+/) ?? [];
  const groupStyles = new Set(Object.values(doc.groups ?? {}).flatMap(g =>
    g.ports?.length ? [...tokens(g), ...g.ports.flatMap(tokens)] : []));
  const nodeStyles = new Set(Object.values(doc.nodes ?? {}).flatMap(n => [...tokens(n), ...(n.ports ?? []).flatMap(tokens)]));
  const fixed = (name: string) => !groupStyles.has(name) || nodeStyles.has(name);
  const sizes = setBy(doc, size).filter(name => fixed(name) || doc.classes?.[name]?.title?.fontSize !== undefined);
  const turns = setBy(doc, style => turn(style) === 'always' ? true : undefined).filter(fixed);
  const minima = setBy(doc, minimum);
  const screen = [
    ...(doc.sheet?.viewport ? ['sheet.viewport'] : []),
    ...(minima.length ? [`minScreenPx of the input classes ${minima.join(', ')}`] : []),
  ];
  const parts = [
    ...(sizes.length ? [groupStyles.size
      ? `hand node and group title fonts stay fixed for ${sizes.join(', ')}. Class sizes apply only to group ports`
      : `the text sizes of the input classes ${sizes.join(', ')} are not applied: a hand layout has fixed fonts`] : []),
    ...(turns.length ? [`turn: always of the input classes ${turns.join(', ')} has no effect: a hand layout already turns each port label on a top or bottom side`] : []),
    ...(screen.length ? [`a hand layout has no viewport check: ${screen.join(' and ')} ${screen.length > 1 || minima.length > 1 ? 'have' : 'has'} no effect`] : []),
  ];
  if (!parts.length) return undefined;
  const path = sizes.length || turns.length || minima.length ? '$.classes' : '$.sheet.viewport';
  return { severity: 'warning', code: 'size-not-applied', path, message: parts.join('; ') } as const;
}
