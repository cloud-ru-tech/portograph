/** The public selectors keep their original timeout-group scope. */
export const TEST_PROJECT_GROUPS = [['default', 'isolated'], ['heavy', 'heavy-isolated'], ['slow', 'slow-isolated']];

function splitProjectFilter(filter) {
  const sign = filter.startsWith('!') ? '!' : '';
  const pattern = filter.slice(sign.length);
  // Vitest treats only * as a wildcard and ignores case in project names.
  const matcher = new RegExp('^' + pattern.split('*').map(RegExp.escape).join('.*') + '$', 'i');
  return TEST_PROJECT_GROUPS.flatMap(([original, isolated]) =>
    matcher.test(original) && !matcher.test(isolated) ? ['--project=' + sign + isolated] : []);
}

/** Keep all other arguments and any tokens after the CLI's literal separator. */
export function expandTestProjectArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const argument = args[i];
    if (argument === '--') return out.concat(args.slice(i));
    const option = /^(?:--project|-p)(?:=(.*))?$/.exec(argument);
    const value = option && (option[1] ?? args[i + 1]);
    if (!option || value === undefined || (option[1] === undefined && value.startsWith('-'))) {
      out.push(argument);
      continue;
    }
    if (option[1] === undefined) i++;
    // CAC ignores one spelling when a command mixes -p and --project. Use one spelling.
    out.push('--project=' + value, ...splitProjectFilter(value));
  }
  return out;
}
