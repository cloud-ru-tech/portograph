export interface PmsetStats { sleep: number; darkWake: number; userWake: number }
export interface PmsetEvent { stamp: string; ms: number; kind: 'Sleep' | 'Wake' | 'DarkWake'; detail: string }
export function isOnBattery(battOutput: string | undefined): boolean;
export function parsePmsetStats(statsOutput: string | undefined): PmsetStats | undefined;
export function parsePmsetTimestamp(text: string): number;
export function parsePmsetLogEvents(logOutput: string | undefined, startMs: number, endMs: number): PmsetEvent[];
export function formatSleepReport(input: { events?: readonly PmsetEvent[]; statsDelta?: PmsetStats; logFailed?: boolean }): string | undefined;
export function beginPowerMonitor(options?: { onWarn?: (line: string) => void; now?: () => number }): { finish(): string | undefined };
