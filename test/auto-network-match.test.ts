import { describe, expect, it } from 'vitest';
import { compose, evaluate, evaluateSnapshot } from '../src/auto/evaluate.js';
import { autoLayout, makeNetwork } from '../src/auto/index.js';
import { bodyField, captionField, pinField } from '../src/auto/network-match.js';
import type { Caption, Item } from '../src/auto/types.js';
import { parse } from '../src/input.js';

const doc = parse(`title: Sheet
duos: {pair: {nodes: [a, b]}}
nodes:
  a: {class: router, description: north, ports: [p]}
  b: {class: router}
  c: {}
links: [[a.p, c, {label: spare}]]
`);
const net = makeNetwork(doc), drawing = autoLayout(doc).recommended.drawing;

describe('the check of a drawing against its network', () => {
  it('names each field of a body and of a port that differs', () => {
    const item = net.items.find(b => b.id === 'a')!, drawn = drawing.items.find(b => b.id === 'a')!;
    expect(bodyField(item, drawn)).toBeUndefined();
    for (const key of ['kind', 'parent', 'class', 'contentStyle', 'icon', 'stackedIcon', 'cardIcon', 'role', 'duoId', 'titleSide', 'mesh'])
      expect(bodyField(item, { ...drawn, [key]: 'other' })).toBe(key);
    for (const key of ['title', 'description'] as const) for (const part of ['text', 'font', 'weight', 'lineHeight', 'w', 'h'])
      expect(bodyField(item, { ...drawn, [key]: { ...drawn[key], [part]: 'other' } } as Item)).toBe(`${key}.${part}`);
    const pin = net.pins.find(p => p.id === 'a.p')!, terminal = drawing.pins.find(p => p.id === 'a.p')!;
    expect(pinField(pin, terminal)).toBeUndefined();
    for (const key of ['owner', 'kind', 'active', 'class', 'label', 'labelStyle', 'textRotation', 'w', 'h'])
      expect(pinField(pin, { ...terminal, [key]: key === 'label' ? undefined : 'other' })).toBe(key);
  });
  it('refuses a duo with another id', () => {
    const copy = structuredClone(drawing);
    copy.items.find(b => b.duoId)!.duoId = 'other';
    expect(evaluate(net, copy).errors).toContain('Missing or invalid body :duo:pair');
  });
  it('compares a caption that the network and the drawing share', () => {
    // `compose` puts the title of the network itself into the drawing.
    const own = makeNetwork(doc), composed = compose(own, drawing, drawing.links);
    expect(composed.title).toBe(own.title);
    expect(evaluate(own, composed).errors).toEqual([]);
    composed.title!.lineHeight = NaN;
    expect(evaluate(own, composed).errors).toContain('Changed sheet title');
    expect(evaluateSnapshot(own, composed).errors).toContain('Changed sheet title');
  });
  it('takes only two absent captions as equal without a comparison', () => {
    expect(captionField(undefined, undefined, 'label')).toBeUndefined();
    for (const [a, b] of [[undefined, net.title], [net.title, undefined], [undefined, null], [null, undefined]])
      expect(captionField(a as Caption | undefined, b as Caption | undefined, 'label')).toBe('label');
  });
});
