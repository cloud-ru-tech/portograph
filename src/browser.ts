// The browser entry (`dist/browser.js`, `dist/portograph.umd.cjs`): local auto layout, replay of a
// saved layout, SVG and draw.io export, and the input readers. scripts/build-bundles.mjs bundles it
// with `yaml` and refuses any Node builtin, except two stubs: `node:worker_threads` (only
// `autoLayoutParallel` uses it, and this entry does not export it) and `@resvg/resvg-js` (PNG
// export). Explicit exports below take precedence over the `export *` line. The names of `input.ts` are
// listed as in `index.ts`: that module also exports helpers that only the CLI uses.

export { parse, parseWithDiagnostics, ParseError, migrate, migrateWithDiagnostics } from './input.js';
export type { InputDiagnostic, DiagnosticSeverity, SourceDiagnostic, ParseResult, MigrationResult } from './input.js';
export * from './api.js';

export type { Content, Endpoint, Group, InputDocument, Link, Node, Port, Role, Sheet, ClassStyle, ClassFields, TextStyle, PortLabelStyle, LabelTurn, LineStyle, NodeContentStyle, TitleSide, PlacementRelation, PlacementStrength, Viewport } from './schema.js';
export { ROLES, TITLE_SIDES } from './schema.js';
export { InputError } from './validation.js';
export { parseInput, parseTopology } from './parse.js';
export { convertV2 } from './convert.js';
export type { ConversionResult, DroppedField } from './convert.js';
export { stringifyInput } from './serialize.js';
export { linkId, linkIds, endpointText } from './link-id.js';
export { measureText, FONT_FAMILY } from './text/index.js';

export {
  autoLayout, autoDrawioDiagnostics, autoSvgDiagnostics, makeNetwork, evaluate, saveAutoLayout, restoreAutoLayout,
  renderAutoSvg, renderAutoDrawio, viewportWarnings, rankCandidates, NoValidLayout, IncrementalLayoutError, SVG_BINDING_SCHEMA,
} from './auto/index.js';
export type {
  LayoutOptions, ExportOptions, ViewportWarning, AutoTheme, Drawing, Engine, Network, Wire, Terminal, Metrics,
  PlacementConflict, PlacementOutcome, LayoutSearch, Candidate, Proposal, Revision, Refusal, SearchWork, IncrementalReport,
} from './auto/index.js';
