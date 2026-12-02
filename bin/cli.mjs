// portograph command line. Plain JavaScript: it loads the built library from
// dist/ at run time, so `npm run build` must run before the CLI is usable.
//
// This process parses arguments, prints diagnostics to stderr and writes artifacts. It does no
// layout work itself. `layout`, `render` and `score` run in one child process (`compute.mjs`),
// because that is the only boundary that can really stop them: ELK and libavoid run in worker
// threads *inside* that child, and `score()` is synchronous, so an in-thread timer or a
// `Promise.race` could not interrupt either. The parent owns the single absolute deadline and
// kills the child on expiry, which takes its worker threads with it.
import { fork } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as nodeModule from 'node:module';
import { fileURLToPath } from 'node:url';
import { VERDANA_WARNING, verdanaInstalled } from './font-check.mjs';

// Node 22.1 and newer keep the compiled code of the library on disk between runs; older Node has no such call. The cache holds compiled code only.
nodeModule.enableCompileCache?.();
const require = nodeModule.createRequire(import.meta.url);
const { version } = require('../package.json');
const COMPUTE = fileURLToPath(new URL('./compute.mjs', import.meta.url));

async function loadLibrary() {
  try {
    return await import('../dist/portograph.js');
  } catch (error) {
    // A missing solver package is also ERR_MODULE_NOT_FOUND; only a missing bundle means "build first".
    if (error && error.code === 'ERR_MODULE_NOT_FOUND' && !existsSync(new URL('../dist/portograph.js', import.meta.url))) {
      throw new Error('portograph: build output missing; run `npm run build` first', { cause: error });
    }
    throw error;
  }
}

/** All of a stream as UTF-8 text; stdin is read here, in the parent, so the child needs no handle on it. */
async function readAll(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** The deadline a command really gets. The environment override exists so tests can prove the
 * termination path with real computational work instead of waiting a minute. */
function deadlineMs(fallback, flagMs) {
  if (flagMs !== undefined) return flagMs;
  const raw = process.env.PORTOGRAPH_COMMAND_DEADLINE_MS;
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`portograph: PORTOGRAPH_COMMAND_DEADLINE_MS must be a positive number of milliseconds`);
  return value;
}

/**
 * When the deadline clock starts. A test hook only: `PORTOGRAPH_COMMAND_DEADLINE_FROM=elk-worker`
 * starts the `PORTOGRAPH_COMMAND_DEADLINE_MS` clock when the first ELK worker starts, so a test can
 * prove the kill during real ELK work on a host of any speed. Until then, the shipped deadline holds.
 */
function deadlinePlan(fallback, flagMs) {
  const limitMs = deadlineMs(fallback, flagMs);
  const from = process.env.PORTOGRAPH_COMMAND_DEADLINE_FROM;
  if (from === undefined) return { startMs: limitMs };
  if (from !== 'elk-worker') throw new Error(`portograph: PORTOGRAPH_COMMAND_DEADLINE_FROM must be elk-worker`);
  return { startMs: fallback, elkMs: limitMs };
}

/**
 * Run the compute job in a child process under one absolute deadline.
 *
 * Returns `{ ok: true, result }`, or `{ ok: false, kind, message, diagnostics }` where `kind` is
 * `input` or `processing`. Progress and diagnostics reach `io.err` while the child still runs, so
 * a long command is not silent.
 */
function compute(request, io, plan, inputText, counts, startedAt) {
  return new Promise((resolve) => {
    // The child's own budget always counts from the start. The test hook moves only this process's deadline.
    const commandDeadlineAt = startedAt + plan.startMs;
    let deadlineAt = commandDeadlineAt, limitText = `${plan.startMs} ms`, timer, elkArmed = false;
    let child;
    try {
      child = fork(COMPUTE, [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    } catch (error) {
      resolve({ ok: false, kind: 'processing', message: `could not start the compute process: ${error.message}`, diagnostics: [] });
      return;
    }
    // `settled`: the outcome is known, so no message of the child is printed or counted any more (the summary line is the last line, and it counts what was printed).
    // `released`: the parent has let go of the child and of its pipes; only then does the stream output stop. A descendant that keeps a pipe open cannot hold the command.
    let settled = false, released = false, exited = false, closedAll = false, pending, hard = false, graceTimer;
    // Nothing the child writes to its own streams is ever an artifact. Forward both to stderr so a worker crash is visible without being able to pollute the primary artifact on stdout.
    // Under `--diagnostics json` each chunk becomes one JSON record, so every line of stderr parses.
    for (const [name, stream] of [['stdout', child.stdout], ['stderr', child.stderr]]) {
      stream?.setEncoding('utf8');
      stream?.on('data', (chunk) => {
        if (released) return;
        io.err.write(request.diagnostics === 'json' ? `${JSON.stringify({ kind: 'child-output', stream: name, text: chunk })}\n` : chunk);
      });
    }
    if (request.progress || process.env.PORTOGRAPH_PROGRESS === '1') {
      io.err.write(`${request.diagnostics === 'json' ? JSON.stringify({ kind: 'progress', event: 'compute-process', pid: child.pid }) : `portograph: compute process ${child.pid}`}\n`);
    }
    const deadlineFailure = (message) => ({ ok: false, kind: 'processing', code: 'COMMAND_DEADLINE', message });
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      // Whatever the outcome, this process tree stops here: SIGKILL cannot be caught or delayed, and it takes the child's ELK and libavoid worker threads with it.
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve(pending.ok ? { ...pending, deadlineAt, limitText } : pending);
    };
    // After the direct child is reaped: a hard stop releases at once; a normal end gives the pipes a short drain, never past the deadline.
    const check = () => {
      if (!settled || released || !exited) return;
      if (hard || closedAll) { release(); return; }
      if (graceTimer === undefined) graceTimer = setTimeout(release, Math.max(1, Math.min(100, deadlineAt - Date.now())));
    };
    const finish = (value, kill = false) => {
      if (settled) return;
      if (value.ok && Date.now() >= deadlineAt) { value = deadlineFailure(`the command did not finish within ${limitText}; no artifacts were published`); kill = true; }
      settled = true;
      pending = value;
      hard = kill;
      if (kill && !exited) child.kill('SIGKILL');
      // A stuck or dead-slow reaping must not hold the command either.
      if (kill) setTimeout(release, 500).unref();
      check();
    };
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const failure = deadlineFailure(`the command did not finish within ${limitText}; no layout, score or gate result was produced`);
        if (!settled) { finish(failure, true); return; }
        // The deadline is still armed while the pipes drain: it ends the wait and turns an unpublished result into the deadline failure.
        if (!released) { pending = failure; hard = true; if (!exited) child.kill('SIGKILL'); check(); }
      }, Math.max(1, deadlineAt - Date.now()));
    };
    arm();
    child.once('exit', () => { exited = true; setImmediate(check); });
    child.once('close', () => { closedAll = true; check(); });

    child.on('message', (message) => {
      if (settled) return;
      if (message.type === 'diagnostic' || message.type === 'progress') {
        io.err.write(`${message.text}\n`);
        if (message.type === 'diagnostic' && message.code !== undefined) counts.set(message.code, (counts.get(message.code) ?? 0) + 1);
      }
      else if (message.type === 'result') finish(message.value);
      else if (message.type === 'elk-worker' && plan.elkMs !== undefined && !elkArmed) {
        elkArmed = true;
        deadlineAt = Date.now() + plan.elkMs;
        limitText = `${plan.elkMs} ms after the ELK worker started`;
        arm();
      }
    });
    child.on('error', (error) => finish({ ok: false, kind: 'processing', message: `compute process failed: ${error.message}` }, true));
    // A queued result message is delivered before this turn of the loop ends; defer so an exit
    // that follows a successful send is not mistaken for a silent death.
    child.on('exit', (code, signal) => setImmediate(() => finish({ ok: false, kind: 'processing',
      message: `compute process ended without a result (${signal ? `signal ${signal}` : `exit code ${code}`})` })));
    // The child's budget is longer under the test hook; `watchdog` lets its progress lines report the time left to the deadline that really applies.
    child.send({ type: 'run', request, inputText, deadlineAt: commandDeadlineAt + (plan.elkMs ?? 0), startedAt, watchdog: { startMs: plan.startMs, ...(plan.elkMs === undefined ? {} : { elkMs: plan.elkMs }) } });
  });
}

/** Stage every artifact before replacing any destination; roll back the set on an I/O failure. */
function publishArtifacts(entries) {
  for (const [path] of entries) {
    if (existsSync(path) && !lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink()) {
      throw new Error(`${path} is not a file`);
    }
  }
  const temporary = mkdtempSync(join(dirname(entries[0][0]), '.portograph-'));
  const installed = [], saved = [];
  let removeTemporary = true;
  try {
    for (const [index, [, contents]] of entries.entries()) writeFileSync(join(temporary, `new-${index}`), contents);
    for (const [index, [path]] of entries.entries()) {
      const backup = join(temporary, `old-${index}`);
      // lstat also sees a dangling symlink, which existsSync deliberately does not.
      try { lstatSync(path); renameSync(path, backup); saved.push([path, backup]); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      renameSync(join(temporary, `new-${index}`), path);
      installed.push(path);
    }
  } catch (error) {
    try {
      for (const path of installed.reverse()) rmSync(path, { force: true });
      for (const [path, backup] of saved.reverse()) renameSync(backup, path);
    } catch (rollbackError) {
      removeTemporary = false;
      throw new Error(`${error.message}; rollback failed: ${rollbackError.message}; retained backups in ${temporary}`, { cause: rollbackError });
    }
    throw error;
  } finally {
    if (removeTemporary) rmSync(temporary, { recursive: true, force: true });
  }
}

function writeArtifacts(command, result, io, library) {
  const { EXIT, sidecarPaths, formatStatus } = library;
  const status = (severity, code, message) => io.err.write(`${formatStatus(command.diagnostics, severity, code, message)}\n`);
  if (command.output === undefined) {
    io.out.write(result.primary);
    if (!result.primary.endsWith('\n')) io.out.write('\n');
  } else {
    try {
      if (result.sidecars) {
        const paths = sidecarPaths(command.output);
        publishArtifacts([[command.output, result.primary], [paths.layout, result.sidecars.layout], [paths.score, result.sidecars.score]]);
        status('info', 'WROTE', `wrote ${command.output}, ${paths.layout}, ${paths.score}`);
      } else {
        publishArtifacts([[command.output, result.primary]]);
        status('info', 'WROTE', `wrote ${command.output}`);
      }
    } catch (error) {
      status('error', 'OUTPUT_FAILED', `cannot write ${command.output}: ${error.message}`);
      return EXIT.inputError;
    }
  }
  let code = EXIT.ok;
  if (result.passed === false) {
    status('error', 'GATE_FAILED', 'an enforced gate or assertion failed; see the score report');
    if (!command.allowGateFailures) code = EXIT.gateFailure;
  }
  // `--fail-on-removed` is no gate: a removed link is judged by this flag alone, also with `--allow-gate-failures`.
  if (command.failOnRemoved && result.removedLinks > 0) {
    status('error', 'LINKS_REMOVED', `${result.removedLinks} link(s) removed by the router and not drawn; each ROUTE_GAP_REJECTED or ROUTE_CHECKPOINT_SKIPPED warning names one`);
    code = EXIT.gateFailure;
  }
  return code;
}

/**
 * Run the CLI on `argv` (without the node and script paths).
 * Writes to `io.out` / `io.err` and returns the process exit code.
 */
export async function main(argv, io = { out: process.stdout, err: process.stderr, in: process.stdin }) {
  // The command clock starts here: the library load, the stdin read and the font scan count against the deadline.
  const startedAt = Date.now();
  const library = await loadLibrary();
  const { COMMAND_DEADLINE_MS, EXIT, formatDiagnosticSummary, formatStatus, helpText, isVerb, parseCommand } = library;
  const [verb, ...rest] = argv;

  if (verb === undefined || verb === '--help' || verb === '-h') {
    io.out.write(helpText());
    return EXIT.ok;
  }
  if (verb === '--version' || verb === '-V') {
    io.out.write(`${version}\n`);
    return EXIT.ok;
  }
  if (!isVerb(verb)) {
    io.err.write(`portograph: unknown verb '${verb}'\n\n${helpText()}`);
    return EXIT.inputError;
  }
  if (rest.includes('--help') || rest.includes('-h')) {
    io.out.write(helpText());
    return EXIT.ok;
  }

  let command;
  try {
    command = parseCommand(verb, rest);
  } catch (error) {
    // A caller that asked for JSON gets JSON for a usage error too; the option is read before parsing fails.
    const asJson = rest.includes('--diagnostics=json') || rest.some((argument, index) => argument === '--diagnostics' && rest[index + 1] === 'json');
    if (asJson) io.err.write(`${formatStatus('json', 'error', 'USAGE', error.message)}\n`);
    else io.err.write(`portograph: ${error.message}\n\nRun 'portograph --help' for the full usage.\n`);
    return EXIT.inputError;
  }

  let plan;
  try {
    plan = deadlinePlan(COMMAND_DEADLINE_MS, command.deadlineMs);
  } catch (error) {
    io.err.write(`${error.message}\n`);
    return EXIT.inputError;
  }

  // Codes of the diagnostics the child printed; a code seen twice or more gets a summary line at the very end of the text output.
  const counts = new Map();
  const finished = (code) => {
    if (command.diagnostics !== 'json') for (const line of formatDiagnosticSummary(counts)) io.err.write(`${line}\n`);
    return code;
  };

  let inputText;
  if (command.input === '-') {
    // The stdin read is bounded by the same deadline as the rest of the command; a producer that never closes stops here with exit code 3.
    let timer;
    // A unique value, so no content of stdin can be taken for the timer.
    const late = Symbol('stdin deadline');
    const overdue = new Promise((resolve) => { timer = setTimeout(resolve, Math.max(1, startedAt + plan.startMs - Date.now()), late); });
    try {
      const read = readAll(io.in);
      read.catch(() => {});
      if ((await Promise.race([read, overdue])) === late) {
        io.in.destroy?.();
        io.err.write(`${formatStatus(command.diagnostics, 'error', 'COMMAND_DEADLINE', `the command did not finish within ${plan.startMs} ms; stdin was not complete in time, no layout, score or gate result was produced`, true)}\n`);
        return finished(EXIT.processingFailure);
      }
      inputText = await read;
    } catch (error) {
      io.err.write(`${formatStatus(command.diagnostics, 'error', 'STDIN_FAILED', `cannot read stdin: ${error.message}`)}\n`);
      return EXIT.inputError;
    } finally {
      clearTimeout(timer);
    }
  }

  // Only the CLI looks at the machine's fonts; the library output stays a pure function of the document.
  if ((verb === 'render' || verb === 'layout') && !verdanaInstalled()) {
    io.err.write(`${formatStatus(command.diagnostics, 'warning', 'FONT_MISSING', VERDANA_WARNING, true)}\n`);
    // The same code from the child (a stored warning of a layout) counts in the same summary.
    counts.set('FONT_MISSING', (counts.get('FONT_MISSING') ?? 0) + 1);
  }

  // The library load, the stdin read and the font scan have run: no compute process starts for a command that has no time left.
  if (Date.now() >= startedAt + plan.startMs) {
    io.err.write(`${formatStatus(command.diagnostics, 'error', 'COMMAND_DEADLINE', `the command did not finish within ${plan.startMs} ms; no layout, score or gate result was produced`, true)}\n`);
    return finished(EXIT.processingFailure);
  }

  const outcome = await compute(command, io, plan, inputText, counts, startedAt);
  // Expiry is checked again before anything is published; a result after the deadline is no result.
  if (outcome.ok && Date.now() < outcome.deadlineAt) return finished(writeArtifacts(command, outcome.result, io, library));
  if (outcome.ok) {
    io.err.write(`${formatStatus(command.diagnostics, 'error', 'COMMAND_DEADLINE', `the command did not finish within ${outcome.limitText}; no artifacts were published`, true)}\n`);
    return finished(EXIT.processingFailure);
  }
  io.err.write(`${formatStatus(command.diagnostics, 'error', outcome.code ?? (outcome.kind === 'input' ? 'INVALID_INPUT' : 'FAILED'), outcome.message, Boolean(outcome.code), outcome.owners)}\n`);
  return finished(outcome.kind === 'input' ? EXIT.inputError : EXIT.processingFailure);
}
