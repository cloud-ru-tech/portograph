import { describe, expect, it } from 'vitest';
import {
  autoLayout, evaluate, makeNetwork, measureText, parseTopology, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout,
} from '../src/index.js';

const sample = `sheet: {flow: TB}
nodes: {a: [i, spare, idle], b: [i]}
links: [[a.i,b.i]]`;

describe('port gravity', () => {
  it.each(['grid','free'] as const)('measures active and idle ports before %s placement and keeps upright alternatives', engine => {
    const doc = parseTopology(sample);
    const net = makeNetwork(doc);
    const {recommended, alternatives} = autoLayout(doc, {engine});
    const options = [recommended,...alternatives];
    expect(options.some(c => c.drawing.pins.every(p => p.textRotation === undefined))).toBe(true);
    const d = options.find(c => c.portOrientation === 'outward')!.drawing;
    expect(evaluate(net,d).errors).toEqual([]);
    expect(d.pins.some(p => !p.active && p.textRotation === -90)).toBe(true);
    expect(d.pins.some(p => p.side === 'E' || p.side === 'W')).toBe(true);
    for (const p of d.pins) {
      const pin = net.pins.find(q => q.id === p.id)!;
      const vertical = p.side === 'N' || p.side === 'S';
      expect(p.textRotation).toBe(vertical ? -90 : undefined);
      expect([p.w,p.h]).toEqual(vertical ? [pin.h,pin.w] : [pin.w,pin.h]);
    }
    const restored = restoreAutoLayout(doc,saveAutoLayout(doc,d));
    expect(renderAutoSvg(restored)).toBe(renderAutoSvg(d));
    expect(renderAutoDrawio(restored)).toBe(renderAutoDrawio(d));
  });

  it('keeps both ends bottom-to-top even when shared lanes make the port square', () => {
    const doc = parseTopology(`sheet: {flow: TB}
nodes: {a: [i], b: [i]}
links: [[a.i,b.i],[a.i,b.i],[a.i,b.i],[a.i,b.i]]`);
    const {recommended,alternatives} = autoLayout(doc);
    const d = [recommended,...alternatives].find(c => c.portOrientation === 'outward')!.drawing;
    expect(new Set(d.pins.map(p => p.side))).toEqual(new Set(['N','S']));
    for (const p of d.pins) {
      expect(p.w).toBe(p.fan);
      expect(p.h).toBe(p.w);
      // The pill includes horizontal padding. Check that the lettering itself
      // would fit upright, so only the explicit heading can cause the turn.
      const label = p.label!;
      expect(measureText(label.text, { fontSize: label.font, weight: label.weight }).width).toBeLessThan(p.w);
      expect(p.textRotation).toBe(-90);
    }
    expect(d.links).toHaveLength(4);
    expect(renderAutoSvg(d).match(/rotate\(-90 /g)).toHaveLength(2);
    expect(renderAutoDrawio(d).match(/horizontal=0/g)).toHaveLength(2);
  });

  it('rejects a wrong heading and an unmeasured turn', () => {
    const doc = parseTopology(sample);
    const {recommended,alternatives} = autoLayout(doc);
    const d = [recommended,...alternatives].find(c => c.portOrientation === 'outward')!.drawing;
    const pin = d.pins.find(p => p.textRotation)!;
    Object.assign(pin,{textRotation:90});
    expect(() => renderAutoSvg(d)).toThrow(/textRotation must be -90 or absent/);
    expect(() => saveAutoLayout(doc,d)).toThrow(/textRotation must be -90 or absent/);
    delete pin.textRotation;
    expect(() => saveAutoLayout(doc,d)).toThrow(/^Cannot save invalid drawing: port \S+ \S+ /);
  });
});
