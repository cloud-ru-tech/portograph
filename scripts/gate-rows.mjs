/**
 * What `gate:branch` reads from the output of `gate:compare` (scripts/gate-compare.mjs) and `npm run sweep` (scripts/sweep.mjs): the rows it
 * fails on, the sheets it checks for R3, and the sweep sheets that fail.
 */

/** The WORSE and FAIL rows of gate:compare output, as `{ flag, file, column, base, head }`. */
export function worseRows(text) {
  return text.split('\n').filter((line) => /\s(WORSE|FAIL)$/.test(line)).map((line) => {
    const [, flag] = /\s(WORSE|FAIL)$/.exec(line);
    const [file, column, base, head] = line.replace(/\s+(WORSE|FAIL)$/, '').split(/\s{2,}/);
    return { flag, file, column, base, head };
  });
}

/** The sheets of gate:compare output to check for R3: those whose hash changed and those only the head has, sorted. */
export function changedSheets(text) {
  const rows = text.split('\n').map((line) => line.trimEnd().split(/\s{2,}/));
  const hashed = rows.filter(([, column]) => column === 'hash').map(([file]) => file);
  const added = rows.filter(([, column, base]) => column === '(sheet)' && base === '-').map(([file]) => file);
  return [...new Set([...hashed, ...added])].filter((file) => /\.ya?ml$/.test(file)).sort();
}

/** The sweep sheets that fail, as `name: <rest of the line>`: every line that is not `<name>\tok`, whatever the base. */
export function sweepFailures(text) {
  return text.split('\n').filter(Boolean).flatMap((line) => {
    const [name, rest = ''] = line.split('\t');
    return rest === 'ok' ? [] : [`${name}: ${rest || '(no result)'}`];
  });
}
