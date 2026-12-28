import type { Choice, Fault } from './propose.js';

/** A complete drawing that failed, with the questions that it asked and the number of the answers to each. */
export type Failed = Fault & { counts: Map<string, number> };
type Change = [key: string, answer: number];
/** Faults that share a question. `walk`: the changes that are left to try. */
interface Group { keys: ReadonlySet<string>; faults: number; walk: Change[] }

const nameOf = (fault: ReadonlySet<string>) => [...fault].sort().join(' ');

/** Look for a choice that gives a drawing when the first one fails, also when it fails in more than one place.
 *
 * Faults that share no question are independent, so each group of faults walks through its own changes, and one drawing
 * tries the next change of every group. A group whose number of faults goes down keeps its change. So the number of
 * drawings follows the longest walk and not the product of all. When the own changes of the faults do not help, one
 * change of any other question follows at a time: a port on another node can take the room that a fault needs. When such
 * a change brings a fault back that an earlier one settled, the earlier one goes.
 *
 * The faults only choose what to try next: a result is a complete drawing that passed each check. `concerns`: whether a
 * question is about one of the objects of a fault. `attempt` gives undefined when the work is used up, and 'known' for a
 * choice that was tried. The result is the choice that gave the drawing, or nothing. */
export function mend<T extends object>(first: Failed, concerns: (key: string, fault: ReadonlySet<string>) => boolean, attempt: (choice: Choice) => T | Failed | 'known' | undefined): { choice: Choice; drawn: T } | undefined {
  let settled = new Map<string, number>(), now = first;
  const seen = new Set<string>(), stateOf = (f: Failed) => f.step + ':' + f.faults.map(nameOf).sort().join('|');
  const open = (counts: Failed['counts'], wanted: (key: string) => boolean): Change[] => [...counts].filter(([key]) => wanted(key))
    .flatMap(([key, options]) => Array.from({ length: options }, (_, n): Change => [key, n]).filter(([, n]) => n !== (settled.get(key) ?? 0)));
  const groupsOf = ({ faults, counts }: Failed): Group[] => {
    let found: { keys: Set<string>; faults: number }[] = [];
    for (const fault of faults) {
      const keys = new Set([...counts.keys()].filter(key => concerns(key, fault)));
      if (!keys.size) continue;
      const joined = found.filter(g => [...g.keys].some(key => keys.has(key)));
      found = [...found.filter(g => !joined.includes(g)), { keys: new Set([...joined.flatMap(g => [...g.keys]), ...keys]), faults: joined.reduce((n, g) => n + g.faults, 1) }];
    }
    return found.map(g => ({ ...g, walk: open(counts, key => g.keys.has(key)) }));
  };
  let groups = groupsOf(first);
  const accept = (choice: Choice, trial: Failed) => {
    settled = new Map(choice); now = trial; seen.add(stateOf(trial));
    // A group that this drawing did not help goes on in its walk.
    groups = groupsOf(trial).map(g => groups.find(o => o.faults === g.faults && o.keys.size === g.keys.size && [...g.keys].every(key => o.keys.has(key))) ?? g);
  };
  const left = (group: Group, trial: Failed) => trial.faults.filter(fault => [...group.keys].some(key => concerns(key, fault))).length;

  /** One drawing with the next change of every group. */
  function together(steps: { group: Group; change: Change }[]) {
    const choice = new Map([...settled, ...steps.map(s => s.change)]), trial = attempt(choice);
    if (!trial || trial === 'known' || !('faults' in trial)) return trial && trial !== 'known' ? { choice, drawn: trial } : trial;
    if (trial.step < now.step) {
      // An earlier step fails now, so the others of this drawing got no answer: they try their change again.
      const bad = steps.filter(s => left(s.group, trial));
      if (bad.length) for (const s of steps) if (!bad.includes(s)) s.group.walk.unshift(s.change);
      return 'known';
    }
    const good = steps.filter(s => trial.step > now.step || left(s.group, trial) < s.group.faults);
    if (good.length) accept(new Map([...settled, ...good.map(s => s.change)]), trial);
    return 'known';
  }
  /** One change of any question. */
  function alone() {
    const had = new Set(now.faults.map(nameOf));
    const helps = (t: Failed) => t.step > now.step || (t.step === now.step && !seen.has(stateOf(t)) && (t.faults.length < now.faults.length || (t.faults.length === now.faults.length && !t.faults.some(f => had.has(nameOf(f))))));
    for (const change of open(now.counts, () => true)) {
      let choice = new Map([...settled, change]), trial = attempt(choice);
      if (trial && trial !== 'known' && 'faults' in trial) {
        const back = trial.faults.filter(f => !had.has(nameOf(f))), kept = [...settled].filter(([key]) => !back.some(f => concerns(key, f)));
        if (back.length === trial.faults.length && kept.length < settled.size) {
          const other = new Map([...kept, change]), again = attempt(other);
          if (!again) return undefined;
          if (again !== 'known' && (!('faults' in again) || helps(again))) { choice = other; trial = again; }
        }
      }
      if (!trial) return undefined;
      if (trial === 'known') continue;
      if (!('faults' in trial)) return { choice, drawn: trial };
      if (helps(trial)) { accept(choice, trial); return 'known'; }
    }
    return undefined;
  }

  seen.add(stateOf(first));
  for (;;) {
    const steps = groups.flatMap(group => { const change = group.walk.shift(); return change ? [{ group, change }] : []; }), found = steps.length ? together(steps) : alone();
    if (found !== 'known') return found;
  }
}
