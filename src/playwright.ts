// Playwright Test reporter. In playwright.config.ts:
//
//   reporter: [['list'], ['okproof/playwright', { dir: '.okproof' }]]
//
// Typed structurally so okproof needs no dependency on @playwright/test.
import { mkdir } from 'node:fs/promises';
import { signResultsReceipt, type SignReceiptOptions } from './results-receipt.js';
import { safeWriteFile } from './safe-write.js';
import { dirname, isAbsolute, relative, basename } from 'node:path';
import { finalize, type FinalizeOptions } from './finalize.js';
import { EXPECTED_FAILURE, type TestOutcome } from './ledger.js';
import { readRetryHistory, retryHistoryForStatus, MAX_RETRY_HISTORY } from './retry-history.js';

interface PwTestCase {
  title: string;
  titlePath(): string[];
  id?: string;
  location?: { file?: string };
  /** `test.info().annotations` / `test('x', { annotation: { type: 'okproof', description: '142.3' } }, ...)`. */
  annotations?: Array<{ type?: string; description?: string }>;
  /** "failed" under test.fail(), "skipped" under test.skip()/fixme(); "passed" otherwise. */
  expectedStatus?: string;
}

interface PwStep {
  category?: string;
  steps?: PwStep[];
}

/**
 * Count Playwright `expect` steps (soft assertions included) in a result's step
 * tree. Undefined when the result carries no step list, so the count is unknown.
 */
export function countAssertions(steps: unknown): number | undefined {
  if (!Array.isArray(steps)) return undefined;
  let count = 0;
  const stack: unknown[] = [...steps];
  while (stack.length > 0) {
    const step = stack.pop() as PwStep | null | undefined;
    if (!step || typeof step !== 'object') continue;
    if (step.category === 'expect') count++;
    if (Array.isArray(step.steps)) stack.push(...step.steps);
  }
  return count;
}

interface PwTestResult {
  steps?: PwStep[];
  status: 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';
  retry: number;
  duration: number;
  attachments: Array<{ name: string; path?: string; contentType: string }>;
}

const STATUS: Record<PwTestResult['status'], string> = {
  passed: 'passed',
  failed: 'failed',
  timedOut: 'timed-out',
  skipped: 'skipped',
  interrupted: 'interrupted',
};

/**
 * The describe titles between the file and the test. Playwright's titlePath() is [root, project, file, ...describes, test],
 * so the project and file entries must never be read for tags (a file called "[okproof:7.card].spec.ts" would otherwise
 * claim the criterion for every test in it). The file entry is found by the test's own file path; without it, none are read.
 */
export function describeTitles(titlePath: string[], file?: string): string[] {
  if (file === undefined) return [];
  const slash = (p: string): string => p.split('\\').join('/');
  const f = slash(file);
  const at = titlePath.findIndex((s, i) => i < titlePath.length - 1 && s !== '' && (f === slash(s) || f.endsWith('/' + slash(s))));
  return at < 0 ? [] : titlePath.slice(at + 1, -1);
}

/**
 * The title okproof reads tags from: the test's own title, plus any [okproof:...] tag on an enclosing describe
 * (a tag on a describe covers the tests inside it).
 */
export function titleWithSuiteTags(title: string, titlePath: string[], file?: string): string {
  const extra: string[] = [];
  for (const segment of describeTitles(titlePath, file)) {
    let from = 0;
    for (;;) {
      const open = segment.indexOf('[okproof:', from);
      if (open < 0) break;
      const close = segment.indexOf(']', open);
      if (close < 0) break;
      const tag = segment.slice(open, close + 1);
      if (!title.includes(tag) && !extra.includes(tag)) extra.push(tag);
      from = close + 1;
    }
  }
  return extra.length === 0 ? title : `${title} ${extra.join(' ')}`;
}

const ANNOTATION_ID = /^[\w-]+\.[a-z0-9-]+$/;

/**
 * Tags from Playwright annotations of type "okproof": `{ type: 'okproof', description: '142.3' }` (several ids may be
 * separated by commas or spaces) claims the criterion just like a [okproof:142.3] tag in the title. Ids already in the title are skipped.
 */
export function annotationTags(title: string, annotations: unknown): string[] {
  if (!Array.isArray(annotations)) return [];
  const out: string[] = [];
  for (const a of annotations as Array<{ type?: unknown; description?: unknown }>) {
    if (!a || a.type !== 'okproof' || typeof a.description !== 'string') continue;
    for (const id of a.description.split(/[\s,]+/)) {
      const tag = `[okproof:${id}]`;
      if (ANNOTATION_ID.test(id) && !title.includes(tag) && !out.includes(tag)) out.push(tag);
    }
  }
  return out;
}

/** A trace path without the runner's absolute directory: relative to the working directory when inside it, else the file name. */
export function shortEvidencePath(path: string, cwd: string = process.cwd()): string {
  if (!isAbsolute(path)) return path;
  const rel = relative(cwd, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split('\\').join('/') : basename(path);
}

/** Reporter options: the finalize options, plus where to write this run's results as CTRF JSON. */
export interface ReporterOptions extends FinalizeOptions {
  /**
   * Write this run's outcomes to a CTRF JSON file that `okproof gate --results` can merge with other files. Default: none,
   * except under --shard, where it is `okproof-results/shard-<n>-of-<total>.json`. Upload each shard's file as an artifact,
   * download them into one folder and run `okproof gate --results 'okproof-results/*.json'`.
   */
  resultsFile?: string;
  /** Opt-in exact CTRF receipt. Requires a new explicit resultsFile and receipt path per run. */
  receipt?: SignReceiptOptions;
}

/** CTRF JSON for the outcomes, with the assertion counts the reporter knows (JUnit cannot carry them). */
export function outcomesToCtrf(outcomes: TestOutcome[]): object {
  const tests = outcomes.map((o) => {
    const flaky = o.status === 'flaky';
    const status = o.status === 'passed' || flaky ? 'passed' : o.status === 'skipped' ? 'skipped' : o.status === EXPECTED_FAILURE ? EXPECTED_FAILURE : 'failed';
    const retryHistory = retryHistoryForStatus(o.retryHistory, o.status);
    return {
      name: o.title,
      status,
      ...(flaky ? { flaky: true } : {}),
      ...(o.file ? { filePath: o.file } : {}),
      ...(o.evidence || o.assertions !== undefined || retryHistory ? { extra: { ...(o.evidence ? { evidence: o.evidence } : {}), ...(o.assertions !== undefined ? { assertions: o.assertions } : {}), ...(retryHistory ? { okproofRetryHistory: retryHistory } : {}) } } : {}),
    };
  });
  return { results: { tool: { name: 'okproof-playwright' }, summary: { tests: tests.length }, tests } };
}

export default class OkproofPlaywrightReporter {
  private readonly options: ReporterOptions;
  private shardLabel: string | undefined;
  /** Latest result per test; a pass after a retry is recorded as flaky. */
  private readonly results = new Map<string, TestOutcome>();

  /** True for a --shard run: this process saw only some of the tests. */
  private sharded = false;

  constructor(options: ReporterOptions = {}) {
    this.options = options;
  }

  onBegin(config?: { shard?: unknown }): void {
    this.sharded = config?.shard !== undefined && config.shard !== null;
    const s = config?.shard as { current?: unknown; total?: unknown } | null | undefined;
    if (this.sharded && typeof s?.current === 'number' && typeof s?.total === 'number') this.shardLabel = `${s.current}-of-${s.total}`;
  }

  onTestEnd(test: PwTestCase, result: PwTestResult): void {
    const key = test.id ?? test.titlePath().join(' > ');
    const previous = this.results.get(key);
    const observed = { retry: result.retry, status: STATUS[result.status] };
    // A gap, ambiguous event or over-cap run is unknown rather than a guessed history.
    const retryHistory = !previous ? readRetryHistory([observed])
      : previous.retryHistory && previous.retryHistory.length < MAX_RETRY_HISTORY
        ? readRetryHistory([...previous.retryHistory, observed]) : undefined;
    let status = STATUS[result.status];
    if (status === 'passed' && result.retry > 0) status = 'flaky';
    // A test.fail() test that happens to pass is still one Playwright expected not to pass: never credit it.
    if ((status === 'passed' || status === 'flaky') && test.expectedStatus !== undefined && test.expectedStatus !== 'passed') status = EXPECTED_FAILURE;
    const trace = result.attachments.find((a) => a.name === 'trace' && a.path)?.path;
    const evidence = trace ? shortEvidencePath(trace) : `${status} in ${(result.duration / 1000).toFixed(1)}s`;
    const assertions = countAssertions(result.steps);
    const base = titleWithSuiteTags(test.title, test.titlePath(), test.location?.file);
    const viaAnnotation = annotationTags(base, test.annotations);
    this.results.set(key, { title: viaAnnotation.length === 0 ? base : `${base} ${viaAnnotation.join(' ')}`, ...(test.location?.file ? { file: test.location.file } : {}), status, evidence, ...(assertions !== undefined ? { assertions } : {}), ...(retryHistory ? { retryHistory } : {}) });
  }

  async onEnd(): Promise<void | {status: 'failed'}> {
    // A shard sees only some of the tests, so its ledger would mark the others untested and its PR comment
    // would fight the other shards'. Write nothing to GitHub from a shard; gate on the merged results instead.
    const { resultsFile: wanted, receipt, ...finalizeOptions } = this.options;
    const options: FinalizeOptions = this.sharded ? { ...finalizeOptions, github: false } : finalizeOptions;
    const resultsFile = wanted ?? (this.sharded ? `okproof-results/shard-${this.shardLabel ?? 'x'}.json` : undefined);
    if (receipt && !wanted) {
      console.error('okproof: receipt signing requires a new explicit resultsFile.');
      return {status:'failed'};
    }
    if (resultsFile !== undefined) {
      try {
        await mkdir(dirname(resultsFile), { recursive: true });
        const output = JSON.stringify(outcomesToCtrf([...this.results.values()]));
        await safeWriteFile(resultsFile, output, receipt ? {exclusive:true} : {});
        if (receipt) await signResultsReceipt(resultsFile, receipt, Buffer.from(output));
        console.log(`okproof: wrote ${this.results.size} results to ${resultsFile} (merge shard files with okproof gate --results).`);
      } catch (e) {
        if (receipt) {
          console.error('okproof: could not write a fresh report and its results receipt.');
          return {status:'failed'};
        }
        console.log(`okproof: could not write ${resultsFile}: ${(e as Error).message}`);
      }
    }
    const { lines } = await finalize([...this.results.values()], options);
    for (const line of lines) console.log(line);
    if (this.sharded) console.log('okproof: sharded run, so no PR comment was written. Merge the shards\' results and run okproof gate --results on them.');
  }

  printsToStdio(): boolean {
    return false;
  }
}
