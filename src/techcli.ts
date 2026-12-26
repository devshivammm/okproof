// Command-line handlers for `okproof diff` and `okproof revert-check`.
import { errorMessage } from './errors.js';
import { runDifferential } from './differential.js';
import { runRevertCheck } from './revert.js';
import { runMutate } from './mutate-run.js';
import { runRedFirst } from './red-first.js';
import { commandEnv } from './scrub-env.js';

interface Parsed {
  values: Map<string, string>;
  switches: Set<string>;
  positional: string[];
}

function parse(list: string[], valued: string[], switches: string[], command: string): Parsed {
  const out: Parsed = { values: new Map(), switches: new Set(), positional: [] };
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    if (!a.startsWith('--')) {
      out.positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (switches.includes(key) && eq === -1) out.switches.add(key);
    else if (valued.includes(key)) {
      const v = eq === -1 ? list[++i] : a.slice(eq + 1);
      if (v === undefined || (eq === -1 && v.startsWith('--'))) throw new Error(`--${key} needs a value.`);
      out.values.set(key, v);
    } else throw new Error(`Unknown option ${a} for okproof ${command}.`);
  }
  return out;
}

function positiveInt(p: Parsed, key: string, fallback: number, max: number): number {
  const raw = p.values.get(key);
  if (raw === undefined) return fallback;
  if (!/^[1-9]\d{0,6}$/.test(raw) || Number(raw) > max) throw new Error(`--${key} takes a whole number from 1 to ${max}, got "${raw}".`);
  return Number(raw);
}

function common(p: Parsed, command: string, format: string | undefined) {
  const test = p.values.get('test');
  const results = p.values.get('results');
  if (!test || !results) throw new Error(`okproof ${command} needs --test "<command>" and --results <file> (the file your test command writes).`);
  const f = p.values.get('format') ?? format;
  if (f !== undefined && f !== 'junit' && f !== 'ctrf') throw new Error(`Unknown --format "${f}". Use junit or ctrf.`);
  return { test, results, format: f, base: p.values.get('base'), issue: p.values.get('issue'), dir: p.positional[0], timeoutSec: positiveInt(p, 'timeout', 600, 86400) };
}

// Validate before creating temporary worktrees, including an explicit --inherit-env conflict.
function configureCommandEnv(p: Parsed): void {
  const inherit = p.switches.has('inherit-env');
  commandEnv(inherit ? { ...process.env, OKPROOF_INHERIT_ENV: '1' } : process.env, { allowInherit: true });
  if (inherit) process.env.OKPROOF_INHERIT_ENV = '1';
}

/** okproof diff: returns the exit code (0 proven, 1 problems, 2 could not run). */
export async function runDiffCommand(list: string[], format: string | undefined): Promise<number> {
  try {
    const p = parse(list, ['base', 'test', 'results', 'format', 'issue', 'timeout'], ['allow-preexisting', 'inherit-env'], 'diff');
    configureCommandEnv(p);
    const r = await runDifferential({ ...common(p, 'diff', format), allowPreexisting: p.switches.has('allow-preexisting'), log: (l) => console.log(l) });
    if (!r.ok) console.error('okproof diff: some criteria are not proven by this change (not-differential, regressed or failing).');
    return r.ok ? 0 : 1;
  } catch (e) {
    console.error(errorMessage(e));
    return 2;
  }
}

/** okproof revert-check: returns the exit code (0 covered, 1 uncovered or inconclusive, 2 could not run). */
export async function runRevertCommand(list: string[], format: string | undefined): Promise<number> {
  try {
    const p = parse(list, ['base', 'test', 'results', 'format', 'issue', 'timeout', 'max-runs', 'max-mutants'], ['allow-uncovered', 'mutate', 'allow-survivors', 'inherit-env'], 'revert-check');
    configureCommandEnv(p);
    if (p.switches.has('mutate')) {
      const m = await runMutate({ ...common(p, 'revert-check --mutate', format), allowSurvivors: p.switches.has('allow-survivors'), maxMutants: positiveInt(p, 'max-mutants', 20, 1000), log: (l) => console.log(l) });
      if (!m.ok) console.error('okproof revert-check --mutate: some criteria are weakly covered: mutants of their code survived.');
      return m.ok ? 0 : 1;
    }
    const r = await runRevertCheck({
      ...common(p, 'revert-check', format),
      allowUncovered: p.switches.has('allow-uncovered'),
      maxRuns: positiveInt(p, 'max-runs', 20, 1000),
      log: (l) => console.log(l),
    });
    if (!r.ok) console.error('okproof revert-check: some criteria are uncovered or inconclusive; inspect observed outcomes before claiming coverage.');
    return r.ok ? 0 : 1;
  } catch (e) {
    console.error(errorMessage(e));
    return 2;
  }
}

/** okproof red-first: returns the exit code (0 every criterion red-first or pre, 1 some are not, 2 could not run). */
export async function runRedFirstCommand(list: string[], format: string | undefined): Promise<number> {
  try {
    const p = parse(list, ['base', 'test', 'results', 'format', 'issue', 'timeout'], ['inherit-env'], 'red-first');
    configureCommandEnv(p);
    const r = await runRedFirst({ ...common(p, 'red-first', format), log: (l) => console.log(l) });
    if (!r.ok) console.error('okproof red-first: some criteria were not seen failing on the base commit and passing on HEAD.');
    return r.ok ? 0 : 1;
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}
