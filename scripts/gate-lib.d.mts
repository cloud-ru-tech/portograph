export const ROOT: string;
export const CORPUS_ROOTS: readonly string[];
export const NOT_SHEETS: ReadonlySet<string>;
export function isCorpusSheet(file: string): boolean;
export function sheets(directory: string, root?: string): string[];
export function corpusSheets(root?: string): string[];
export const COLUMNS: readonly string[];
export const COUNT_COLUMNS: readonly string[];
export const SIZE_COLUMNS: readonly string[];
export const CHECKS: readonly string[];
export const REQUIRED_EXPORTS: readonly string[];
export const INCOMPATIBLE_EXIT: number;
export class IncompatibleEngineError extends Error { constructor(missing: string[]) }
export function openPipeline(root?: string): Promise<{ api: Record<string, (...args: never[]) => unknown>; close(): void }>;
export function deadlineMs(): number;
export function oneLine(text: unknown, limit?: number): string;
export function failure(error: unknown): string;
export function outputArgument(argv: string[], usage: string): string;
export function elapsed(start: number): string;
export function withGateLock<T>(work: () => T | Promise<T>): Promise<T>;
export class CorpusTsvError extends Error {}
export const INCOMPARABLE: string;
export interface CorpusRow { cells?: Record<string, string>; error?: string }
export interface CorpusTsv { columns: string[]; rows: Map<string, CorpusRow>; incomparable?: string }
export function readCorpusTsv(path: string): CorpusTsv;
export function checkSet(text: string): Set<string>;
export function area(text: string): number;
export function worseFlags(base: Record<string, string>, head: Record<string, string>): string[];
export function ownFailures(row: CorpusRow): [string, string][];
