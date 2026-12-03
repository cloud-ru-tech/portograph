import type { LayoutRuntime, Rect } from '../model/index.js';

export const SCENE_COUNTER_KEYS = [
  'linkOverForeignPill',
  'linkOverForeignName',
  'pillOverNodeName',
  'pillOverPill',
  'nodeOutsideFrame',
] as const;

export type GateId = 'G1' | 'G2' | 'G3' | 'G4' | 'G5' | 'G6' | 'G7' | 'G8' | 'G9';
export interface GateViolation { code: string; elements: string[]; message: string }
export interface GateResult { passed: boolean; severity: 'error' | 'warning'; violations: GateViolation[] }
export interface ScoreMetrics {
  /** `count` is every routed crossing; `faint` (present only with a fan family) those of two members of one family, which `value` weighs 0.09 each. */
  crossings: { value: number; count: number; faint?: number; routedLinks: number; ratio: number };
  bends: { value: number; mean: number; max: number; total: number };
  continuity: { value: number; eligible: number; alternating: number };
  compactness: { value: number; global: number; groups: Record<string, number> };
  gridAlignment: number;
  flow: { value: number; downward: number; eligible: number };
  aspectRatio: number;
  segmentUniformity: { value: number; mean: number; std: number; count: number };
  symmetry: number;
}
export interface ScoreCounters {
  overlaps: number; bundledLength: number; barCross: number; labelHits: number;
  labelsOmitted: number; stubs: number; removedLinks: number; groupLinks: number; lanesUsed: number;
  inversions: number; fallbackUsed: boolean; deadlineHit: boolean;
  /** The ids of the links stage 8 removed, in the order of `links`: the list behind `removedLinks` (its length). Always present; empty when no link is removed. */
  removedLinkIds: string[];
  /** Drawn links (routed or overlay) crossing a port pill of a node that is not one of their ends (field-2026-12 ticket 08); no gate reads it. */
  linkOverForeignPill: number;
  /** Drawn links (routed or overlay) crossing the name box of a node that is not one of their ends (field-2026-12 ticket 08); no gate reads it. */
  linkOverForeignName: number;
  /** Rendered port pills overlapping a node name box, own node or foreign (field-2026-12 ticket 08); no gate reads it. */
  pillOverNodeName: number;
  /** Unordered pairs of distinct rendered port pills whose boxes overlap (field-2026-12 ticket 08); no gate reads it. */
  pillOverPill: number;
  /** Nodes whose rectangle is not contained inside the drawn frame of their group (field-2026-12 ticket 08); no gate reads it. */
  nodeOutsideFrame: number;
  /** Link-label and group-or-frame-box pairs where the label lies across the box's border (`labelCrossesBorder`); present only when one does. No gate reads it. */
  labelBorderCrossings?: number;
  /** Pairs of runs of two overlay paths that share a track (`sharedTrackPairs`, architecture-2 ticket 23): collinear, nearer than the overlay track pitch, overlapping or meeting end to end. Mesh-bus members are left out (their bar is shared by design). Present only when one pair is; no gate reads it. */
  overlayTrackShares?: number;
  /**
   * The row wrap counters for ticket 08 (row-wrap.md, Section 10; field-2026-12 ticket 30): placed wraps, their lines, their far-line ends and
   * their bent overlay links. Present only when a group writes `lines`; no gate reads it. The wrap probes are a count of the command, not of
   * the model: `attemptCounters.wrapCost.probes`.
   */
  rowWraps?: { rows: number; lines: number; farLineEnds: number; bentOverlay: number };
  /** The mesh buses drawn; present only when there is one, so a model without a bus keeps the counters it always had. */
  meshBuses?: number;
  /** The routed segments that cross a mesh bus riser (mesh-bus.md, section 11.5); no gate reads them. */
  riserCrossings?: number;
  /** The joined pairs of mesh buses (one riser each); present only with a riser. */
  meshBusRisers?: number;
  /** The trunk joins of mesh buses (three buses or more, one trunk each); present only with a trunk. */
  meshBusTrunks?: number;
  /** The routed segments that cross a trunk or a bar extension (mesh-bus.md, section 12.7); no gate reads them. */
  trunkCrossings?: number;
}
/** The raw counts of each link family, beside Q and never inside it. */
export interface ScoreCounts {
  routed: { links: number; bent: number; turns: number; crossings: number };
  overlay: {
    links: number; bent: number; turns: number;
    /** The crossings among the overlay links, one count per named mode (`layout/read/crossings.ts`): `pairs` counts path pairs, `points` counts crossing points. */
    crossings: { pairs: number; points: number };
    /** Overlay links of a mesh bus: counted here and in no other overlay number. */
    meshBusLinks: number;
  };
}
export interface ScoreAdvisory {
  metric: string;
  actual: number;
  target: number;
  relation: '<=' | '>=';
  /** Offending element-id tuples for scene-counter advisories; absent on metric threshold advisories. */
  elements?: string[][];
}
export interface ScoreAssertion { code: 'golden-crossings' | 'baseline'; passed: boolean; actual: number; expected: number; tolerance: number }
export interface ScoreOptions { force?: boolean; golden?: boolean; baseline?: number }
export interface ScoreSnapshot {
  Q: number;
  passed: boolean;
  nodeCount: number;
  gates: Record<GateId, GateResult>;
  metrics: ScoreMetrics;
  counters: ScoreCounters;
  counts: ScoreCounts;
  canvas: Rect | null;
  advisories: ScoreAdvisory[];
  assertions: ScoreAssertion[];
}
export interface ScoreReport { snapshot: ScoreSnapshot; runtime: LayoutRuntime }
