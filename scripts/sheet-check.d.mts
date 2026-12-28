/** The measurement of one sheet; see `sheet-check.mjs`. The input and the drawing are the library's own JSON shapes. */
type Doc = object;
type Drawing = object;
export function endText(end: object): string;
export function drawingLinkIds(doc: { links: object[] }): string[];
export function contractEnd(end: object): string;
export function contractLinkIds(doc: { links: object[] }): string[];
export function declaredPorts(doc: Doc): (({ node: string } | { group: string }) & { port: string; ordinal: number; class?: string; meta?: object })[];
export function framedDuos(doc: Doc): { id: string; nodes: [string, string]; label?: string; parent?: string }[];
export function bendCount(points: { x: number; y: number }[]): number;
export function crossingCount(links: { points: { x: number; y: number }[] }[]): number;
export function wiringProblems(doc: Doc, drawing: Drawing): string[];
export function geometryProblems(drawing: Drawing): string[];
export function placementProblems(doc: Doc, drawing: Drawing): string[];
export function metricProblems(reported: object, measured: object, drawing: Drawing): string[];
export function replayProblems(api: object, doc: Doc, drawing: Drawing, saved: string, exports: { svg?: string; drawio?: string }): { problems: string[]; restored?: Drawing };
export function svgProblems(svg: string, drawing?: Drawing): string[];
export function classTokens(text: string | undefined): string | undefined;
export function drawioProblems(doc: Doc, xml: string, drawing?: Drawing): string[];
export function shortHash(text: string): string;
export interface Measured { status: 'ok'; saved?: string; cells: Record<string, string>; problems: Record<string, string[]> }
/** The checks of a finished layout of `doc`, such as an incremental one. */
export function measureLayout(api: object, doc: Doc, search: object): Measured;
export function measureSheet(api: object, text: string): Measured;
export function row(file: string, cells: Record<string, string>): string;
export interface FileResult { file: string; status: string; line?: string; problems?: Record<string, string[]>; error?: string; detail?: string; ms: number }
export function diagnosticLines(file: string, result: FileResult): string[];
export function measureFile(api: object, file: string, root?: string, cache?: { write(file: string, source: string, entry: { saved: string }): void }): FileResult;
export function handExportProblems(doc: Doc, geometry: object, routes: object, svg: string, xml: string): string[];
