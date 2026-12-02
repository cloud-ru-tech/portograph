import { parse } from '../../src/index.js';

/** Fixed seed. Every sheet has a keyed row and a foreign tier with a described link. */
export function wrapSheets(moves: boolean) {
  let seed = 0x230f1201;
  const next = (max: number): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 0x100000000 * max);
  };
  return Array.from({ length: 200 }, (_, i) => {
    const count = 3 + next(6), lines = 2 + next(4);
    const groups = {
      wrap: { tier: 0, lines, ...(i % 3 ? { label: 'Neru ' + 'room '.repeat(i % 8) } : {}) },
      relay: { tier: 1, ...(i % 5 ? { label: 'Tovan' } : {}) },
      terminal: { tier: 2 },
    };
    const nodes = {
      ...Object.fromEntries(Array.from({ length: count }, (_, at) => [
        'r' + at, { group: 'wrap', size: { width: 76 + next(265), height: 40 + next(65) } },
      ])),
      a: { group: 'relay', size: { width: 70 + next(120), height: 44 }, ports: [{ name: 'side', side: 'right' }] },
      b: { group: 'relay', size: { width: 70 + next(120), height: 44 }, ports: [{ name: 'face', side: 'left' }] },
      c: { group: 'terminal', size: { width: 80, height: 46 } },
    };
    const links = [
      ['a.side', 'b.face', { route: 'overlay', label: 'Veln ' + 'switch '.repeat(2 + next(12)) }],
      ['b', 'c', { route: 'orthogonal', label: 'Talma' }],
    ];
    return parse(JSON.stringify({
      portograph: 2, layout: { moveBeforeGrow: moves, autoArrange: false }, groups, nodes, links,
    }));
  });
}
