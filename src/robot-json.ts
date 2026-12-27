// Explicit adapter for final native Robot Framework 7.3.2 test-run JSON.
import { MAX_RESULTS_BYTES, oneLine } from './junit.js';
import { MAX_TESTS_PER_ENTRY } from './result-limits.js';
import type { TestOutcome } from './ledger.js';
import type { ResultsMeta } from './results-meta.js';

export const ROBOT_JSON_FORMAT = 'robot-json' as const;

const fail = (reason: string): never => { throw new Error('Robot JSON: ' + reason); };
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('expected an object.');
  return value as Record<string, unknown>;
};
const rows = (value: unknown): unknown[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return fail('expected an array.');
  return value;
};
const name = (value: unknown): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\u0000\r\n]/.test(value)) {
    return fail('missing or invalid suite, test or source name.');
  }
  return value;
};
const neutral = (value: string): string => oneLine(value).replaceAll('[okproof:', '[okproof :');
const criterionTag = /^okproof:[\w-]+\.[a-z0-9-]+(?:#(?:[0-9a-f]{4}|[0-9a-f]{8}))?$/;

function status(value: unknown): 'PASS' | 'FAIL' | 'SKIP' {
  if (value !== 'PASS' && value !== 'FAIL' && value !== 'SKIP') return fail('missing or unsupported terminal status.');
  return value;
}

export function parseRobotJson(text: string): { outcomes: TestOutcome[]; meta: ResultsMeta } {
  if (Buffer.byteLength(text, 'utf8') > MAX_RESULTS_BYTES) fail('report exceeds the buffered results limit.');
  let input: unknown;
  try {
    input = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return fail('malformed JSON.');
  }
  const report = object(input);
  if (typeof report.generator !== 'string' || !/^Robot 7\.3\.2 \(Python [^\r\n]+\)$/.test(report.generator) ||
      report.schemaVersion !== undefined || report.schemaversion !== undefined || report.rpa !== false) {
    fail('supported input is a native Robot Framework 7.3.2 test-run report. Rebot and other versions are unsupported.');
  }
  if (!Array.isArray(report.errors) || report.errors.some((row) => object(row).level === 'ERROR')) {
    fail('the report has missing diagnostics or records a runner error.');
  }
  const totals = object(object(report.statistics).total);
  const counts = { PASS: 0, FAIL: 0, SKIP: 0 };
  const ids = new Set<string>();
  const outcomes: TestOutcome[] = [];
  function useId(value: unknown, pattern: RegExp): void {
    if (typeof value !== 'string' || value.length > 512 || !pattern.test(value) || ids.has(value)) {
      fail('missing, malformed or duplicate run-local suite or test identifier.');
    } else ids.add(value);
  }
  function visit(inputSuite: unknown, parents: string[]): void {
    if (parents.length >= 24) fail('suite nesting exceeds the supported depth.');
    const suite = object(inputSuite);
    useId(suite.id, /^s\d+(?:-s\d+)*$/);
    status(suite.status);
    const chain = [...parents, neutral(name(suite.name))];
    for (const inputTest of rows(suite.tests)) {
      const test = object(inputTest);
      useId(test.id, /^s\d+(?:-s\d+)*-t\d+$/);
      const state = status(test.status);
      const tags = rows(test.tags);
      if (tags.length > 100 || tags.some((tag) => typeof tag !== 'string' || tag.length > 256 || /[\u0000\r\n]/.test(tag))) {
        fail('test tags exceed the supported bounds.');
      }
      const reportedTags = tags as string[];
      if (reportedTags.includes('robot:exit')) fail('the runner marked the execution as stopped early.');
      const markers = reportedTags.filter((tag) => criterionTag.test(tag)).map((tag) => ` [${tag}]`).join('');
      const title = neutral(name(test.name)) + markers;
      const file = oneLine(name(suite.source));
      if (outcomes.length >= MAX_TESTS_PER_ENTRY) fail('the report exceeds the supported testcase count.');
      const setupFailed = state === 'FAIL' && test.setup !== undefined && object(test.setup).status === 'FAIL';
      counts[state]++;
      outcomes.push({
        title, file, suite: chain.join(' > '),
        status: state === 'PASS' ? 'passed' : state === 'FAIL' ? 'failed' : 'skipped',
        ...(reportedTags.length ? { robotTags: reportedTags } : {}),
        ...(setupFailed ? { failureDiagnostic: { kind: 'setup', source: 'robot.setup.status', marker: 'FAIL' } } as const : {}),
      });
    }
    for (const child of rows(suite.suites)) visit(child, chain);
  }
  visit(report.suite, []);
  if (counts.PASS !== totals.pass || counts.FAIL !== totals.fail || counts.SKIP !== totals.skip) {
    fail('test statuses disagree with the declared summary; the report may be incomplete.');
  }
  return { outcomes, meta: { format: ROBOT_JSON_FORMAT, testcases: outcomes.length, declared: outcomes.length, truncated: [] } };
}
