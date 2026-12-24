// Reads CTRF (Common Test Report Format, ctrf.io) JSON into test outcomes.
// Many runners have a CTRF reporter, so this covers them without JUnit.
import { errorMessage } from './errors.js';
import { EXPECTED_FAILURE, type TestOutcome } from './ledger.js';
import { MAX_RESULTS_BYTES, oneLine } from './junit.js';
import { retryHistoryForStatus } from './retry-history.js';

interface CtrfAttachment {
  name?: string;
  contentType?: string;
  path?: string;
}

interface CtrfTest {
  name?: string;
  status?: string;
  duration?: number;
  flaky?: boolean;
  retries?: number;
  /** Earlier attempts of this test (CTRF retryAttempts). A pass with any earlier attempt passed only on retry. */
  retryAttempts?: unknown;
  filePath?: string;
  suite?: unknown;
  attachments?: CtrfAttachment[];
  extra?: { assertions?: unknown; okproofRetryHistory?: unknown };
}

function statusOf(t: CtrfTest): string {
  switch (t.status) {
    case 'passed':
      return t.flaky === true || (t.retries ?? 0) > 0 || (Array.isArray(t.retryAttempts) && t.retryAttempts.length > 0) ? 'flaky' : 'passed';
    case 'failed':
      return 'failed';
    case 'skipped':
    case 'pending':
      return 'skipped';
    // Written only by okproof's own converters (Playwright JSON): the runner expected the test not to pass.
    case EXPECTED_FAILURE:
      return EXPECTED_FAILURE;
    default:
      return 'other';
  }
}

function evidenceOf(t: CtrfTest, status: string): string {
  const atts = Array.isArray(t.attachments) ? t.attachments : [];
  const usable = atts.filter((a) => typeof a?.path === 'string' && a.path !== '');
  const wanted = usable.find((a) => /trace|screenshot/i.test(`${a.name ?? ''} ${a.contentType ?? ''} ${a.path}`));
  if (wanted?.path) return wanted.path;
  const seconds = typeof t.duration === 'number' && Number.isFinite(t.duration) ? ` in ${(t.duration / 1000).toFixed(1)}s` : '';
  const where = typeof t.filePath === 'string' && t.filePath !== '' ? ` (${t.filePath})` : '';
  return `${status}${seconds}${where}`;
}

export function parseCTRF(input: string | object): TestOutcome[] {
  let doc: unknown = input;
  if (typeof input === 'string') {
    if (input.length > MAX_RESULTS_BYTES) {
      throw new Error(`CTRF results are larger than ${MAX_RESULTS_BYTES / (1024 * 1024)} MB; refusing to parse them.`);
    }
    try {
      doc = JSON.parse(input.charCodeAt(0) === 0xfeff ? input.slice(1) : input);
    } catch (err) {
      throw new Error(`Not valid CTRF JSON: ${errorMessage(err)}`);
    }
  }
  const tests = (doc as { results?: { tests?: unknown } } | null)?.results?.tests;
  if (!Array.isArray(tests)) {
    throw new Error('Not a CTRF report: expected results.tests to be an array.');
  }
  const bad = tests.findIndex((t) => t === null || typeof t !== 'object' || Array.isArray(t));
  if (bad >= 0) {
    throw new Error(`Not a CTRF report: results.tests[${bad}] is not a test object.`);
  }
  return (tests as CtrfTest[]).map((t) => {
    const status = statusOf(t);
    const n = t.extra?.assertions;
    const assertions = typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : undefined;
    const retryHistory = retryHistoryForStatus(t.extra?.okproofRetryHistory, status);
    // CTRF carries the suite as a string (older readers) or an array of names, outermost first.
    const suite = Array.isArray(t.suite) ? t.suite.filter((s): s is string => typeof s === 'string' && s !== '').join(' > ') : typeof t.suite === 'string' ? t.suite : '';
    return {
      title: oneLine(typeof t.name === 'string' ? t.name : ''),
      status,
      evidence: oneLine(evidenceOf(t, status)),
      ...(assertions !== undefined ? { assertions } : {}),
      ...(retryHistory ? { retryHistory } : {}),
      ...(typeof t.filePath === 'string' && t.filePath !== '' ? { file: oneLine(t.filePath) } : {}),
      ...(suite !== '' ? { suite: oneLine(suite) } : {}),
    };
  });
}
