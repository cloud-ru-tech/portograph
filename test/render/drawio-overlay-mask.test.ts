import { describe, expect, it } from 'vitest';
import { overlayStrokeMask } from '../../src/render/drawio-overlay-mask.js';

describe('draw.io body cutouts', () => {
  it('cuts a diagonal only between the two fully contained cross-sections', () => {
    const result = overlayStrokeMask([{ x: 0, y: 0 }, { x: 100, y: 100 }],
      [{ x: 30, y: 30, width: 40, height: 40 }], 12);
    const [paint, gap, resume] = result!.pattern.split(' ').map(Number);
    // At 45 degrees the inset on each axis is 6 / sqrt(2). Project it onto the diagonal.
    const enters = Math.SQRT2 * 30 + 6, leaves = Math.SQRT2 * 70 - 6;
    expect(paint).toBeGreaterThanOrEqual(enters);
    expect(paint! + gap!).toBeLessThanOrEqual(leaves);
    expect(paint).toBeCloseTo(enters, 1);
    expect(paint! + gap!).toBeCloseTo(leaves, 1);
    expect(resume).toBeGreaterThan(0);
  });

  it('rounds a fractional cut inward to draw.io dash precision', () => {
    const result = overlayStrokeMask([{ x: 0, y: 5 }, { x: 10, y: 5 }],
      [{ x: 1.237, y: 3, width: 7.526, height: 4 }], 2);
    expect(result?.pattern.split(' ').slice(0, 3)).toEqual(['1.24', '7.52', '1.24']);
  });
});
