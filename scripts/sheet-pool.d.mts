export function sheetWorkers(name: string): number;
export function sheetOrder(files: string[], directory: string, timingsPath?: string): { file: string; index: number; ms: number; bytes: number }[];
export function sheetPool<T = unknown>(url: URL, files: string[], options: {
  directory: string; timingsPath?: string; count: number; env?: NodeJS.ProcessEnv; deadline?: number;
  onTimeout?: (file: string, ms: number) => T; onCrash?: (file: string, reason: string) => T;
}): Promise<T[]>;
export const isSheetWorker: boolean;
export function runSheetWorker(run: (pipeline: object, file: string, rank: number, count: number) => unknown, open?: () => Promise<object>): Promise<void>;
