export const OUTER_STROKE_WIDTH: number;
export interface IconTile { size: number; radius: number; inset: number; scale: number; strokeWidth: number }
export const STENCIL_SETS: Record<'butt' | 'round' | 'hand' | 'handLegend', { tile: IconTile; pen: string }>;
export function svgPathToStencilCommands(d: string, tile?: IconTile): string;
export function iconStencilXml(icon: string, set?: 'butt' | 'round' | 'hand' | 'handLegend'): string;
export function renderIconStencilModule(): string;
