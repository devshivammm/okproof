import { lstat, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { sniffExtraFormat, type ExtraFormat } from './formats.js';
import { readTag } from './junit.js';
import { readRegularFileCapped } from './proof.js';

const MANIFEST_BYTES = 256 * 1024;
const REPORT_BYTES = 1024 * 1024;
const MAX_ENTRIES = 1024;
const MAX_REPORT_CHECKS = 32;
const REPORT_DIRS = ['test-results', 'test-reports', 'reports', 'ctrf', 'playwright-report', 'allure-results'];
const JS_RUNNERS = [
  { runner: 'playwright', packages: ['@playwright/test', 'playwright'] },
  { runner: 'vitest', packages: ['vitest'] },
  { runner: 'jest', packages: ['jest', '@jest/core'] },
] as const;

type DetectedRunner = (typeof JS_RUNNERS)[number]['runner'] | 'pytest';
type Candidate = { runner: DetectedRunner; sources: string[] };
type RunnerDetection = { status: 'detected' | 'ambiguous' | 'unknown'; candidates: Candidate[] };
type ReportCandidate = { path: string; format: 'junit' | 'ctrf' | ExtraFormat };

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

async function readCandidate(path: string, cap: number): Promise<string | undefined> {
  try {
    const result = await readRegularFileCapped(path, cap);
    return 'text' in result ? result.text : undefined;
  } catch {
    return undefined;
  }
}

function parseObject(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (isObject(value)) return value;
  } catch {
    // An unusable manifest supplies no signal.
  }
  return undefined;
}

async function isFile(cwd: string, file: string): Promise<boolean> {
  return (await lstat(join(cwd, file)).catch(() => undefined))?.isFile() === true;
}

/** Recognize existing projects even if their manifests supply no supported runner signal. */
export async function hasProjectManifest(cwd: string): Promise<boolean> {
  for (const file of [
    'package.json', 'pyproject.toml', 'setup.cfg', 'setup.py', 'requirements.txt', 'Pipfile',
    'go.mod', 'Cargo.toml', 'Gemfile', 'composer.json', 'pom.xml', 'build.gradle', 'build.gradle.kts',
  ]) {
    if (await isFile(cwd, file)) return true;
  }
  return false;
}

export async function detectRunner(cwd: string): Promise<RunnerDetection> {
  const candidates: Candidate[] = [];
  const manifest = parseObject(await readCandidate(join(cwd, 'package.json'), MANIFEST_BYTES));
  for (const { runner, packages } of JS_RUNNERS) {
    const sources: string[] = [];
    for (const extension of ['js', 'mjs', 'cjs', 'ts', 'mts', 'cts', ...(runner === 'jest' ? ['json'] : [])]) {
      const file = `${runner}.config.${extension}`;
      if (await isFile(cwd, file)) sources.push(file);
    }
    if (runner === 'jest' && isObject(manifest?.jest)) sources.push('package.json#jest');
    for (const section of ['devDependencies', 'dependencies']) {
      const dependencies = manifest?.[section];
      if (!isObject(dependencies)) continue;
      for (const name of packages) {
        if (typeof dependencies[name] === 'string' && dependencies[name].trim()) {
          sources.push(`package.json#${section}.${name}`);
        }
      }
    }
    if (sources.length > 0) candidates.push({ runner, sources });
  }

  const python: string[] = [];
  // These dedicated pytest files are recognized even when empty.
  for (const file of ['pytest.ini', '.pytest.ini', 'pytest.toml', '.pytest.toml']) {
    if (await isFile(cwd, file)) python.push(file);
  }
  for (const [file, header] of [
    ['pyproject.toml', /^\s*\[tool\.pytest(?:\.ini_options)?\][ \t]*(?:#.*)?$/m],
    ['setup.cfg', /^\s*\[tool:pytest\][ \t]*(?:[#;].*)?$/m],
    ['tox.ini', /^\s*\[pytest\][ \t]*(?:[#;].*)?$/m],
  ] as const) {
    const text = await readCandidate(join(cwd, file), MANIFEST_BYTES);
    if (text !== undefined && header.test(text)) python.push(file);
  }
  if (python.length > 0) candidates.push({ runner: 'pytest', sources: python });
  return { status: candidates.length === 0 ? 'unknown' : candidates.length === 1 ? 'detected' : 'ambiguous', candidates };
}

export function runnerSummary(detection: RunnerDetection): string {
  if (detection.status === 'unknown') return 'No supported test runner detected.';
  const label = detection.status === 'detected' ? 'Detected test runner' : 'Ambiguous test runners';
  return `${label}: ${detection.candidates.map(({ runner, sources }) => `${runner} (${sources.join(', ')})`).join('; ')}.`;
}

function reportFormat(text: string): ReportCandidate['format'] | undefined {
  const head = text.trimStart();
  if (head.startsWith('<')) {
    // Skip a normal XML prologue and comments. Require an actual opening root,
    // since an arbitrary XML file can contain elements named testcase.
    let root = head;
    while (root.startsWith('<?') || root.startsWith('<!--')) {
      const endToken = root.startsWith('<?') ? '?>' : '-->';
      const end = root.indexOf(endToken);
      if (end < 0) return undefined;
      root = root.slice(end + endToken.length).trimStart();
    }
    const tag = root.startsWith('<') ? readTag(root, 0)?.tag : undefined;
    if (tag && !tag.closing) {
      if (tag.name === 'testsuite' || tag.name === 'testsuites') return 'junit';
      if (tag.name === 'testrun') return 'trx';
    }
    return undefined;
  }
  if (head.startsWith('{')) {
    const doc = parseObject(head);
    if (isObject(doc?.results) && Array.isArray(doc.results.tests)) return 'ctrf';
  }
  if (head.startsWith('{') || head.startsWith('[') || /^TAP version \d+\b/.test(head)) {
    return sniffExtraFormat(head, 'report');
  }
  return undefined;
}

async function findReports(cwd: string): Promise<{ candidates: ReportCandidate[]; incomplete: boolean }> {
  const paths: string[] = [];
  let entries = 0;
  let incomplete = false;
  async function scan(dir: string, depth: number) {
    const absolute = join(cwd, dir);
    try {
      if (dir && !(await lstat(absolute)).isDirectory()) return;
      const directory = await opendir(absolute);
      for await (const entry of directory) {
        if (++entries > MAX_ENTRIES) {
          incomplete = true;
          break;
        }
        const path = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory() && depth < 2 && (dir ? !entry.name.startsWith('.') : REPORT_DIRS.includes(entry.name))) {
          await scan(path, depth + 1);
        }
        if (entry.isFile() && /\.(?:xml|trx|tap|json)$/i.test(entry.name) &&
          (!/\.json$/i.test(entry.name) || /(?:^|[._-])(?:ctrf|reports?|results?|junit|jest|playwright|allure)(?:[._-]|$)/i.test(entry.name))) {
          paths.push(path);
        }
      }
    } catch {
      incomplete = true;
    }
  }
  await scan('', 0);
  const candidates: ReportCandidate[] = [];
  for (const path of paths.sort().slice(0, MAX_REPORT_CHECKS)) {
    const text = await readCandidate(join(cwd, path), REPORT_BYTES);
    if (text === undefined) {
      incomplete = true;
      continue;
    }
    const format = reportFormat(text);
    if (format !== undefined) candidates.push({ path, format });
  }
  return { candidates, incomplete: incomplete || paths.length > MAX_REPORT_CHECKS };
}

export async function adoptionAudit(cwd: string) {
  const [runnerDetection, reports] = await Promise.all([detectRunner(cwd), findReports(cwd)]);
  const unknowns = ['Report freshness, completeness and proof are unknown.'];
  if (reports.incomplete) unknowns.push('Some report locations or files could not be inspected within the discovery limits.');
  const runner = runnerDetection.candidates[0]?.runner;
  const chooseRunner = 'Choose the runner you intend to use and pass --runner <name> to okproof init.';
  const runnerAdvice = runnerDetection.status === 'ambiguous'
    ? `${chooseRunner} Configure that runner to emit a fresh JUnit XML or CTRF JSON report.`
    : runner === undefined
      ? 'Configure your runner to emit JUnit XML or CTRF JSON.'
      : `Configure ${runner} to emit a fresh report and use okproof init --runner ${runner} to start adding criteria.`;
  const nextStep = reports.candidates.length > 0
    ? 'Review a report candidate, then run your tests to regenerate it. Once you have criteria and tagged tests, run okproof gate --results <report> --format <format>.' +
      (runnerDetection.status === 'ambiguous' ? ` ${chooseRunner}` : '')
    : runnerAdvice;
  return { schemaVersion: 1 as const, command: 'audit' as const, runnerDetection, reportCandidates: reports.candidates, unknowns, nextStep };
}

export function renderAdoptionAudit(audit: Awaited<ReturnType<typeof adoptionAudit>>): string {
  const reports = audit.reportCandidates.map(({ path, format }) => `  ${JSON.stringify(path)} (${format})`);
  return [
    runnerSummary(audit.runnerDetection),
    ...(reports.length > 0 ? ['Report candidates:', ...reports] : ['No report candidates found.']),
    ...audit.unknowns,
    `Next step: ${audit.nextStep}`,
  ].join('\n');
}
