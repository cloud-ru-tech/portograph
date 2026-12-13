import type { CorpusTsv } from './gate-lib.mjs';
export interface Comparison { lines: [string, string, string, string, string][]; changed: number; worse: Record<string, number>; failing: number; total: number; geometry: number; incomparable?: string }
export function compare(base: CorpusTsv, head: CorpusTsv): Comparison;
export function format(comparison: Comparison): string;
