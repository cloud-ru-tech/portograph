export function reversed(yaml: string, key: 'links' | 'nodes' | 'groups'): string;
export function reversedPlacement(yaml: string): string;
export function hasPlacement(yaml: string): boolean;
export function differences(a: unknown, b: unknown, path?: string): Generator<string>;
export function firstDifference(a: unknown, b: unknown, allowed?: RegExp): string | undefined;
export const INCIDENTAL: readonly ['links', 'nodes', 'groups'];
export function canonicalDrawing<T extends object>(drawing: T): T;
export interface Laid { saved: string; drawing: object }
export function topologyKey(doc: object): string;
export function checkSheet(options: {
  read: () => string;
  topology?: (text: string) => string;
  migrate?: (text: string) => string;
  readWritten?: (text: string) => { saved: string } | undefined;
  lay: (text: string) => Promise<Laid> | Laid;
  describe: (error: unknown) => string;
}): Promise<{ lines: [string, string][]; bad: number }>;
