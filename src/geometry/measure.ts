import { measureText } from '../text/index.js';

/** The geometry step accepts a replacement measurement through this function type. */
export interface TextSize { width: number; height: number }
export interface TextStyle { fontSize: number; lineHeight: number; weight?: 400 | 700 }
export type TextMeasure = (text: string, style: TextStyle) => TextSize;

/** Verdana glyph advances copied from portograph. The legacy export name is kept for callers. */
export const estimateText: TextMeasure = (text, style) => {
  const measured = measureText(text, { fontSize: style.fontSize, weight: style.weight });
  return { width: Math.ceil(measured.width), height: Math.max(1, measured.lines.length) * Math.max(style.lineHeight, measured.lineHeight) };
};
