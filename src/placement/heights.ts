import type { CompiledPlacement, CompiledStatement } from './compile.js';
import { statementText } from './statements.js';

/**
 * The height equations of the authored tree and the statements, as a graph of lower bounds: an edge `u -> v (gap)`
 * means `v >= u + gap`. Only the sign of a gap matters to the proof, so a node half and a group minimum are one unit
 * and a frame terminal adds nothing. Real sizes, terminals and packing need more room, but no positive cycle appears
 * with them that is not here: siblings can always separate in x. Feasible heights prove no route and no drawing.
 */

type VertexKind = 'bottom' | 'centre' | 'row' | 'top';
interface Vertex { kind: VertexKind; id: string }
interface Edge {
  from: number;
  to: number;
  gap: 0 | 1 | 2;
  /** The statement that makes the bound; absent for the tree. */
  statement?: CompiledStatement;
  /** The edge enters its statement on a path: a row costs once however many nodes it has. */
  enters?: true;
}
interface Graph { vertices: Vertex[]; edges: Edge[]; out: Edge[][] }

export interface Witness {
  /** The smallest set of statements that cannot hold together, in authored order. */
  statements: CompiledStatement[];
  /** At most one sentence: the containment and the expansions that join the statements. */
  facts: string[];
}
export interface PlacementProof {
  contradiction?: Witness;
  /** Each preference that contradicts the requirements, in canonical order. */
  conflicts: { statement: CompiledStatement; witness: Witness }[];
}

const byCode = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function heightGraph(compiled: CompiledPlacement, statements: readonly CompiledStatement[]): Graph {
  const kinds = new Map(compiled.tree.map(item => [item.id, item.kind]));
  const vertices: Vertex[] = [];
  for (const { id, kind } of compiled.tree) {
    if (kind === 'node') vertices.push({ kind: 'centre', id });
    else vertices.push({ kind: 'top', id }, { kind: 'bottom', id });
  }
  for (const s of statements) if (s.operator === 'sameRow') vertices.push({ kind: 'row', id: s.key });
  vertices.sort((a, b) => byCode(a.kind, b.kind) || byCode(a.id, b.id));
  const at = new Map(vertices.map((v, i) => [`${v.kind} ${v.id}`, i]));
  const vertex = (kind: VertexKind, id: string) => at.get(`${kind} ${id}`)!;
  // The outer edges of an item: the vertex, and its distance from the edge of the box.
  const top = (id: string) => kinds.get(id) === 'node' ? { at: vertex('centre', id), half: 1 as const } : { at: vertex('top', id), half: 0 as const };
  const bottom = (id: string) => kinds.get(id) === 'node' ? { at: vertex('centre', id), half: 1 as const } : { at: vertex('bottom', id), half: 0 as const };
  const edges: Edge[] = [];
  for (const { id, kind, parent } of compiled.tree) {
    if (kind === 'group') edges.push({ from: vertex('top', id), to: vertex('bottom', id), gap: 1 });
    if (parent === undefined) continue;
    const a = top(id), b = bottom(id);
    edges.push({ from: vertex('top', parent), to: a.at, gap: a.half }, { from: b.at, to: vertex('bottom', parent), gap: b.half });
  }
  for (const statement of statements) {
    if (statement.operator === 'sameRow') {
      const row = vertex('row', statement.key);
      for (const id of statement.ids) {
        const centre = vertex('centre', id);
        edges.push({ from: centre, to: row, gap: 0, statement, enters: true }, { from: row, to: centre, gap: 0, statement });
      }
    } else for (const { upper, lower } of statement.pairs) {
      const a = bottom(upper), b = top(lower);
      edges.push({ from: a.at, to: b.at, gap: (a.half + b.half) as 0 | 1 | 2, statement, enters: true });
    }
  }
  // One order for every walk: source, target, then statement (the tree first).
  edges.sort((a, b) => a.from - b.from || a.to - b.to || byCode(a.statement?.key ?? '', b.statement?.key ?? '') || a.gap - b.gap);
  const out: Edge[][] = vertices.map(() => []);
  for (const edge of edges) out[edge.from]!.push(edge);
  return { vertices, edges, out };
}

/** Tarjan without recursion. The number of a component is larger than the number of each component it leads to. */
function components({ vertices, out }: Graph): number[] {
  const order = vertices.map(() => -1), low = vertices.map(() => 0), component = vertices.map(() => -1);
  const open: number[] = [];
  let visited = 0, found = 0;
  for (let start = 0; start < vertices.length; start++) {
    if (order[start]! >= 0) continue;
    const walk = [{ v: start, next: 0 }];
    while (walk.length) {
      const step = walk.at(-1)!, { v } = step;
      if (!step.next) { order[v] = low[v] = visited++; open.push(v); }
      const edge = out[v]![step.next++];
      if (edge) {
        if (order[edge.to]! < 0) walk.push({ v: edge.to, next: 0 });
        else if (component[edge.to]! < 0) low[v] = Math.min(low[v]!, order[edge.to]!);
        continue;
      }
      walk.pop();
      const caller = walk.at(-1);
      if (caller) low[caller.v] = Math.min(low[caller.v]!, low[v]!);
      if (low[v] !== order[v]) continue;
      for (let member = -1; member !== v;) { member = open.pop()!; component[member] = found; }
      found++;
    }
  }
  return component;
}

const impossible = (graph: Graph, component: readonly number[]) =>
  graph.edges.filter(e => e.gap > 0 && component[e.from] === component[e.to]);

/** A binary heap on (cost, arrival): equal costs leave in the order in which they came. */
class Queue {
  private readonly heap: { cost: number; arrival: number; v: number }[] = [];
  private arrivals = 0;
  private before(a: number, b: number) {
    const x = this.heap[a]!, y = this.heap[b]!;
    return x.cost < y.cost || (x.cost === y.cost && x.arrival < y.arrival);
  }
  private swap(a: number, b: number) { [this.heap[a], this.heap[b]] = [this.heap[b]!, this.heap[a]!]; }
  push(cost: number, v: number) {
    let i = this.heap.push({ cost, arrival: this.arrivals++, v }) - 1;
    for (let up = (i - 1) >> 1; i > 0 && this.before(i, up); up = (i - 1) >> 1) { this.swap(i, up); i = up; }
  }
  pop() {
    if (!this.heap.length) return;
    this.swap(0, this.heap.length - 1);
    const first = this.heap.pop()!;
    for (let i = 0; ;) {
      let least = i;
      for (const child of [2 * i + 1, 2 * i + 2]) if (child < this.heap.length && this.before(child, least)) least = child;
      if (least === i) return first;
      this.swap(i, least);
      i = least;
    }
  }
}

/**
 * The cheapest positive cycle: fewest statements, then fewest edges. A cheapest cycle is simple. It enters a row once,
 * and the pairs of one ancestor statement share an end, so the cost counts distinct statements and the cycle is a
 * conflict of minimum size. Runs only after a failed proof.
 */
function smallestCycle(graph: Graph, component: readonly number[], starts: readonly Edge[]): Edge[] {
  // A simple path has fewer edges than there are vertices, so one number holds both parts of the cost.
  const entry = graph.vertices.length + 1;
  const price = (e: Edge) => (e.enters ? entry : 0) + 1;
  let best = Infinity, cycle: Edge[] = [];
  for (const start of starts) {
    const costs = new Map([[start.to, price(start)]]), via = new Map<number, Edge>(), done = new Set<number>();
    const queue = new Queue();
    queue.push(price(start), start.to);
    for (let step = queue.pop(); step && step.cost < best; step = queue.pop()) {
      if (done.has(step.v)) continue;
      done.add(step.v);
      if (step.v === start.from) {
        best = step.cost;
        cycle = [];
        for (let v = start.from; v !== start.to; v = via.get(v)!.from) cycle.unshift(via.get(v)!);
        cycle.unshift(start);
        break;
      }
      for (const e of graph.out[step.v]!) {
        if (component[e.to] !== component[start.from]) continue;
        const cost = step.cost + price(e);
        if (cost >= (costs.get(e.to) ?? Infinity)) continue;
        costs.set(e.to, cost);
        via.set(e.to, e);
        queue.push(cost, e.to);
      }
    }
  }
  return cycle;
}

/** The facts between the statements of a cycle, from the first authored statement on. */
function witness(graph: Graph, cycle: readonly Edge[]): Witness {
  const statements = [...new Set(cycle.flatMap(e => e.statement ?? []))].sort((a, b) => a.index - b.index);
  const first = cycle.findIndex(e => e.enters && e.statement === statements[0]);
  const walk = [...cycle.slice(first), ...cycle.slice(0, first)];
  const id = (v: number) => graph.vertices[v]!.id;
  const facts: string[] = [];
  // A chain of frames from the outer to the inner item, collected along one run of containment edges.
  let chain: string[] = [];
  const close = () => {
    if (chain.length > 1) facts.push(`${chain[0]} contains ${chain.at(-1)}${chain.length > 2 ? ` through ${chain.slice(1, -1).join(', ')}` : ''}`);
    chain = [];
  };
  for (const [i, edge] of walk.entries()) {
    const { statement } = edge;
    if (!statement) {
      // The height of a frame itself joins its two edges and says nothing about containment.
      if (id(edge.from) === id(edge.to)) { close(); continue; }
      const down = graph.vertices[edge.from]!.kind === 'top';
      if (!chain.length) chain = [id(edge.from)];
      if (down) chain.push(id(edge.to)); else chain.unshift(id(edge.to));
      continue;
    }
    close();
    if (!edge.enters) continue;
    if (statement.operator === 'sameRow') {
      if (statement.ids.length > 2) facts.push(`${statementText(statement)} joins ${id(edge.from)} and ${id(walk[i + 1]!.to)}`);
    } else if (!statement.ids.includes(id(edge.from)) || !statement.ids.includes(id(edge.to)))
      facts.push(`${statementText(statement)} puts ${id(edge.from)} over ${id(edge.to)}`);
  }
  close();
  return { statements, facts: facts.length ? [facts.join(' and ') + '.'] : [] };
}

function conflict(compiled: CompiledPlacement, statements: readonly CompiledStatement[]): Witness | undefined {
  const graph = heightGraph(compiled, statements), component = components(graph);
  const starts = impossible(graph, component);
  return starts.length ? witness(graph, smallestCycle(graph, component, starts)) : undefined;
}

/** Test the requirements together, then each preference alone with them. Preferences that conflict only with each other pass. */
export function provePlacement(compiled: CompiledPlacement): PlacementProof {
  const required = compiled.statements.filter(s => s.strength === 'required');
  const contradiction = conflict(compiled, required);
  if (contradiction) return { contradiction, conflicts: [] };
  return {
    conflicts: compiled.statements.filter(s => s.strength === 'preferred').flatMap(statement => {
      const found = conflict(compiled, [...required, statement]);
      return found ? [{ statement, witness: found }] : [];
    }),
  };
}

/**
 * Heights that satisfy the requirements, by `<kind> <id>` (`centre a`, `top g`, `bottom g`): the longest distances from
 * a common zero, with one value for each component. Undefined for a contradiction.
 */
export function solveHeights(compiled: CompiledPlacement): Map<string, number> | undefined {
  const graph = heightGraph(compiled, compiled.statements.filter(s => s.strength === 'required'));
  const component = components(graph);
  if (impossible(graph, component).length) return;
  const height = new Map<number, number>();
  // Descending component numbers are a topological order.
  for (const e of [...graph.edges].sort((a, b) => component[b.from]! - component[a.from]!)) {
    const from = component[e.from]!, to = component[e.to]!;
    if (from !== to) height.set(to, Math.max(height.get(to) ?? 0, (height.get(from) ?? 0) + e.gap));
  }
  return new Map(graph.vertices.map((v, i) => [`${v.kind} ${v.id}`, height.get(component[i]!) ?? 0]));
}
