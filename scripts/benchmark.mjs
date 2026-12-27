// Maintainer-only, advisory benchmarks. See docs/benchmarks.md.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { assertMatchingBuildConfig, collectPairs, summarizePairs, validPairs } from './benchmark-paired.mjs';

const script = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const schemaVersion = 1;
const validationContract = 'semantic-v1';
const profiles = {
  small: { criteria: 12, outcomes: 120, mappingEntries: 120, sourceFiles: 6, sourceTests: 60 },
  large: { criteria: 200, outcomes: 12_000, mappingEntries: 12_000, sourceFiles: 120, sourceTests: 6_000 },
};
const workloads = ['proof', 'junit', 'ctrf', 'mapping', 'lint'];
const policy = { ratio: 1.5, minMs: 5, minRssKiB: 16 * 1024 };
const usage = [
  'Usage: node scripts/benchmark.mjs [--checkout <path>] [--profile small|large|all] [--samples 1..15]',
  '       node scripts/benchmark.mjs --compare <baseline.json> <candidate.json>',
  '       node scripts/benchmark.mjs --paired <baseline-checkout> <candidate-checkout>',
  '                                  [--profile small|large] [--pairs 16..24 even] [--effect-percent 1..100]',
].join('\n');

function makeFixture(dir, counts) {
  mkdirSync(join(dir, '.okproof'), { recursive: true });
  mkdirSync(join(dir, 'test'));
  const digest = createHash('sha256');
  const bytes = Object.fromEntries(workloads.map((name) => [name, 0]));
  function write(workload, name, content) {
    bytes[workload] += Buffer.byteLength(content);
    digest.update(JSON.stringify([name, content]) + '\n');
    writeFileSync(join(dir, name), content);
  }
  const id = (i) => '133.' + (i % counts.criteria + 1);
  const name = (i) => 'renders frame ' + i;
  const tag = (i) => ' [okproof:' + id(i) + ']';
  const proof = '## #133 Report rendering\n' + Array.from({ length: counts.criteria },
    (_, i) => '- [ ] Render the frame grid for scenario ' + (i + 1)).join('\n') + '\n';
  write('proof', '.okproof/133.md', proof);
  write('junit', 'junit.xml', '<testsuite name="frames" tests="' + counts.outcomes + '">' +
    Array.from({ length: counts.outcomes }, (_, i) => '<testcase classname="frames" name="' +
      name(i) + tag(i) + '" assertions="2" time="0.01">' +
      (i % 23 === 0 ? '<failure message="unexpected frame"/>' : i % 17 === 0 ? '<skipped/>' : '') +
      '</testcase>').join('\n') + '</testsuite>\n');
  write('ctrf', 'ctrf.json', JSON.stringify({ results: { tool: { name: 'synthetic' }, tests:
    Array.from({ length: counts.outcomes }, (_, i) => ({
      name: name(i) + tag(i), status: i % 23 === 0 ? 'failed' : i % 17 === 0 ? 'skipped' : 'passed',
      duration: 10, retries: i % 13 === 0 ? 1 : 0, filePath: 'test/frames.test.ts', extra: { assertions: 2 },
    })) } }) + '\n');
  const mapping = {};
  for (let i = 0; i < counts.mappingEntries; i++) (mapping[id(i)] ??= []).push(name(i));
  write('mapping', 'mapping.json', JSON.stringify(mapping) + '\n');
  const perFile = counts.sourceTests / counts.sourceFiles;
  for (let file = 0; file < counts.sourceFiles; file++) {
    const source = Array.from({ length: perFile }, (_, offset) => {
      const i = file * perFile + offset;
      return file % 2 === 0
        ? 'test("' + name(i) + tag(i) + '", () => {\n  assert.equal(renderFrame().id, expectedFrame.id);\n});'
        : 'def test_renders_frame_' + i + '():  #' + tag(i) + '\n    assert render_frame().id == expected_frame.id';
    }).join('\n\n');
    write('lint', 'test/frames-' + file + (file % 2 === 0 ? '.test.ts' : '_test.py'), source + '\n');
  }
  return { counts, bytes, sha256: digest.digest('hex') };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
}

const validSamples = (n) => Number.isInteger(n) && n >= 1 && n <= 15;
const nonnegative = (n) => Number.isFinite(n) && n >= 0;

// Validate the generated fixture's meaning, not just its row count. These
// assertions run outside the timed interval, and never influence product gates.
function validateWork(workload, counts, observed) {
  const id = (i) => '133.' + (i % counts.criteria + 1);
  const title = (i) => 'renders frame ' + i + ' [okproof:' + id(i) + ']';
  const expected = (n, row) => Array.from({ length: n }, (_, i) => row(i));
  // Compare unordered rows by their full expected identity. Sorting serialized
  // projections also detects duplicate rows without assuming reporter order.
  function sameRows(actual, wanted) {
    const canonical = (rows) => rows.map((row) => JSON.stringify(row)).sort();
    if (!isDeepStrictEqual(canonical(actual), canonical(wanted))) {
      throw new Error(workload + ': unexpected row identity, status, or assertion details.');
    }
  }
  switch (workload) {
    case 'proof':
      if (observed.issue !== '133' || observed.title !== 'Report rendering') {
        throw new Error('proof: unexpected issue or title.');
      }
      sameRows(observed.criteria.map((c) => [c.id, c.index, c.text]),
        expected(counts.criteria, (i) => [id(i), i + 1, 'Render the frame grid for scenario ' + (i + 1)]));
      break;
    case 'junit':
    case 'ctrf':
      sameRows(observed.outcomes.map((t) => [t.title, t.status, t.assertions]),
        expected(counts.outcomes, (i) => [title(i),
          i % 23 === 0 ? 'failed' : i % 17 === 0 ? 'skipped' :
            workload === 'ctrf' && i % 13 === 0 ? 'flaky' : 'passed', 2]));
      break;
    case 'mapping':
      sameRows(observed.outcomes.map((t) => [t.title, t.status]),
        expected(counts.mappingEntries, (i) => [title(i), 'passed']));
      if (observed.lines.length !== 0) throw new Error('mapping: unexpected mapping diagnostics.');
      break;
    case 'lint': {
      if (observed.filesScanned !== counts.sourceFiles || observed.weak.length !== 0 || observed.dangling.length !== 0) {
        throw new Error('lint: unexpected source coverage or findings.');
      }
      const perFile = counts.sourceTests / counts.sourceFiles;
      sameRows(observed.asserting.map((t) => [t.file.replaceAll('\\', '/'), t.name, t.ids]),
        expected(counts.sourceTests, (i) => {
          const file = Math.floor(i / perFile);
          return ['test/frames-' + file + (file % 2 === 0 ? '.test.ts' : '_test.py'),
            file % 2 === 0 ? 'renders frame ' + i : 'test_renders_frame_' + i, [id(i)]];
        }));
      break;
    }
    default: throw new Error('Unknown benchmark workload.');
  }
}

async function measure(checkout, dir, profile, workload, samples) {
  if (!Object.hasOwn(profiles, profile) || !validSamples(samples)) throw new Error('Invalid worker parameters.');
  const counts = profiles[profile];
  const load = (mod) => import(pathToFileURL(join(checkout, 'dist', 'src', mod + '.js')).href);
  let run;
  switch (workload) {
    case 'proof': {
      const { parseProof } = await load('proof');
      run = () => parseProof(readFileSync(join(dir, '.okproof/133.md'), 'utf8'));
      break;
    }
    case 'junit':
    case 'ctrf': {
      const { loadResults } = await load('results-merge');
      const file = workload === 'junit' ? 'junit.xml' : 'ctrf.json';
      run = () => loadResults([file], { cwd: dir, literal: true });
      break;
    }
    case 'mapping': {
      const { readMapping, applyMapping } = await load('mapping');
      const outcomes = Array.from({ length: counts.outcomes }, (_, i) => ({ title: 'renders frame ' + i, status: 'passed' }));
      run = async () => applyMapping(outcomes, await readMapping(dir));
      break;
    }
    case 'lint': {
      const { lintTests } = await load('lint');
      run = () => lintTests({ dir, tests: 'test' });
      break;
    }
    default: throw new Error('Unknown benchmark workload.');
  }
  const sampleMs = [];
  for (let i = 0; i <= samples; i++) {
    const start = performance.now();
    const observed = await run();
    const elapsed = performance.now() - start;
    validateWork(workload, counts, observed);
    if (i > 0) sampleMs.push(elapsed);
  }
  return { profile, workload, sampleMs, medianMs: median(sampleMs), peakRssKiB: process.resourceUsage().maxRSS };
}

function compare(base, candidate) {
  for (const report of [base, candidate]) {
    if (report?.schemaVersion !== schemaVersion || !report.environment || !report.fixtures ||
      !validSamples(report.samples) || !Array.isArray(report.measurements)) throw new Error('Invalid benchmark report.');
  }
  if ((base.validationContract ?? 'counts-only') !== (candidate.validationContract ?? 'counts-only')) {
    throw new Error('Benchmark validation contracts differ; rerun both with the same harness.');
  }
  if (!isDeepStrictEqual(base.environment, candidate.environment)) throw new Error('Benchmark environments differ.');
  if (base.samples !== candidate.samples) throw new Error('Benchmark sample counts differ.');
  if (!isDeepStrictEqual(base.fixtures, candidate.fixtures)) throw new Error('Benchmark fixtures differ.');
  const keys = Object.keys(base.fixtures).flatMap((profile) => workloads.map((workload) => profile + '/' + workload));
  if (keys.length === 0 || [base, candidate].some((report) => report.measurements.length !== keys.length)) {
    throw new Error('Benchmark reports must contain one measurement for each workload and fixture.');
  }
  const regressions = [];
  for (const key of keys) {
    const [profile, workload] = key.split('/');
    const matches = [base, candidate].map((report) => report.measurements.filter((row) =>
      row?.profile === profile && row?.workload === workload));
    if (matches.some((rows) => rows.length !== 1)) throw new Error('Missing or duplicate benchmark measurement: ' + key);
    if (matches.some(([row]) => !Array.isArray(row.sampleMs) || row.sampleMs.length !== base.samples ||
      !row.sampleMs.every(nonnegative) || row.medianMs !== median(row.sampleMs) ||
      !Number.isSafeInteger(row.peakRssKiB) || row.peakRssKiB <= 0)) throw new Error('Invalid measurement: ' + key);
    for (const [metric, floor] of [['medianMs', policy.minMs], ['peakRssKiB', policy.minRssKiB]]) {
      const [before, after] = matches.map(([row]) => row[metric]);
      if (after >= before * policy.ratio && after - before >= floor) {
        regressions.push({ profile, workload, metric, baseline: before, candidate: after });
      }
    }
  }
  return { schemaVersion, policy, baseline: base.build, candidate: candidate.build, regressions };
}

function pairedBuild(checkout) {
  const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
  if (realpathSync(git('rev-parse', '--show-toplevel')) !== checkout) {
    throw new Error('Use the repository root for each paired checkout.');
  }
  if (git('status', '--porcelain', '--untracked-files=all', '--ignored=matching',
    '--', 'src', 'package.json', 'package-lock.json', 'tsconfig.json') !== '') {
    throw new Error('Paired benchmarks require clean committed build inputs.');
  }
  // Use the same freshness checker on both sides, including older revisions.
  execFileSync(process.execPath, [join(root, 'scripts', 'dist-fresh.mjs')], {
    cwd: checkout, stdio: ['ignore', 'ignore', 'inherit'],
  });
  const digest = createHash('sha256');
  function walk(path) {
    for (const entry of readdirSync(join(checkout, 'dist/src', path), { withFileTypes: true })
      .sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)) {
      const name = path + entry.name;
      if (entry.isDirectory()) walk(name + '/');
      else if (entry.isFile()) {
        const hash = createHash('sha256').update(readFileSync(join(checkout, 'dist/src', name))).digest('hex');
        digest.update(JSON.stringify([name, hash]) + '\n');
      } else throw new Error('Paired build output must contain only regular files and directories.');
    }
  }
  walk('');
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const pkg = JSON.parse(readFileSync(join(checkout, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(checkout, 'package-lock.json'), 'utf8'));
  if (typeof pkg.scripts?.build !== 'string' || !lock.packages?.['']) throw new Error('Cannot identify paired build configuration.');
  const typescript = execFileSync(process.execPath, [join(checkout, 'node_modules/typescript/bin/tsc'), '--version'],
    { cwd: checkout, env: { ...process.env, NODE_OPTIONS: '' }, encoding: 'utf8', timeout: 10_000 }).trim();
  if (!/^Version \d+\.\d+\.\d+[0-9A-Za-z.+-]*$/.test(typescript)) throw new Error('Cannot identify the TypeScript compiler.');
  // Preserve dependency declarations/resolutions; ignore only root name/version.
  const packages = { ...lock.packages, '': { ...lock.packages[''] } };
  delete packages[''].name;
  delete packages[''].version;
  const canonical = (value) => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
  const config = {
    tsconfigSha256: hash(readFileSync(join(checkout, 'tsconfig.json'))),
    buildScriptSha256: hash(pkg.scripts.build),
    lockPackagesSha256: hash(JSON.stringify(canonical(packages))),
    typescript,
  };
  return { revision: git('rev-parse', 'HEAD'), distSrcSha256: digest.digest('hex'), config };
}

function pairedReport(args) {
  if (args.length < 2 || args.slice(0, 2).some((path) => !path || path.startsWith('--'))) {
    throw new Error('--paired expects baseline and candidate checkouts.');
  }
  let profile = 'small';
  let pairs = 16;
  let effectPercent = Math.round((policy.ratio - 1) * 100);
  const seen = new Set();
  for (let i = 2; i < args.length; i += 2) {
    const [flag, value] = args.slice(i, i + 2);
    if (seen.has(flag) || !value || value.startsWith('--')) throw new Error('Invalid or repeated paired option ' + flag + '.');
    seen.add(flag);
    if (flag === '--profile') profile = value;
    else if (flag === '--pairs' && /^\d+$/.test(value)) pairs = Number(value);
    else if (flag === '--effect-percent' && /^\d+$/.test(value)) effectPercent = Number(value);
    else throw new Error('Unknown or invalid paired option ' + flag + '.');
  }
  if (!Object.hasOwn(profiles, profile)) throw new Error('Paired --profile must be small or large.');
  if (!validPairs(pairs)) throw new Error('--pairs must be an even integer from 16 to 24.');
  if (effectPercent < 1 || effectPercent > 100) throw new Error('--effect-percent must be an integer from 1 to 100.');

  const [A, B] = args.slice(0, 2).map((path) => realpathSync(resolve(path)));
  const baseline = pairedBuild(A);
  const candidate = pairedBuild(B);
  assertMatchingBuildConfig(baseline.config, candidate.config);
  const environment = { node: process.version, platform: process.platform, arch: process.arch, osRelease: release(),
    cpuModel: cpus()[0]?.model ?? null, availableParallelism: availableParallelism(), totalMemoryBytes: totalmem() };
  const workerEnv = { ...process.env, NODE_OPTIONS: '' };
  const floors = { elapsedMs: policy.minMs, peakRssKiB: policy.minRssKiB };
  const dir = mkdtempSync(join(tmpdir(), 'okproof-bench-paired-'));
  try {
    const workload = 'ctrf';
    const fixtureDir = join(dir, profile);
    const fixtures = { [profile]: makeFixture(fixtureDir, profiles[profile]) };
    const observations = collectPairs(pairs, (side) => {
      const checkout = side === 'A' ? A : B;
      const raw = execFileSync(process.execPath, [script, '--worker', checkout, fixtureDir, profile, workload, '1'],
        { encoding: 'utf8', env: workerEnv, timeout: 120_000 });
      const result = JSON.parse(raw);
      if (result?.profile !== profile || result.workload !== workload || result.sampleMs?.length !== 1) {
        throw new Error('Unexpected paired worker response.');
      }
      return { elapsedMs: result.sampleMs[0], peakRssKiB: result.peakRssKiB };
    });
    const measurements = [{ profile, workload, observations, metrics: summarizePairs(observations, effectPercent, floors) }];
    if (!isDeepStrictEqual(baseline, pairedBuild(A)) || !isDeepStrictEqual(candidate, pairedBuild(B))) {
      throw new Error('A paired checkout changed during measurement.');
    }
    return { schemaVersion, validationContract, mode: 'paired', baseline, candidate, environment, pairs, fixtures,
      policy: { effectPercent, absoluteFloors: floors, uncertainty: 'observed-score-range' }, measurements };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function report(args) {
  if (args.length === 1 && args[0] === '--help') return usage;
  if (args[0] === '--paired') return JSON.stringify(pairedReport(args.slice(1)), null, 2);
  if (args[0] === '--compare') {
    if (args.length !== 3) throw new Error('--compare expects two report files.');
    return JSON.stringify(compare(...args.slice(1).map((path) => JSON.parse(readFileSync(path, 'utf8')))), null, 2);
  }
  let checkout = root;
  let profile = 'all';
  let samples = 5;
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = args.slice(i, i + 2);
    if (!['--checkout', '--profile', '--samples'].includes(flag)) throw new Error('Unknown option ' + flag + '.');
    if (!value || value.startsWith('--')) throw new Error(flag + ' requires a value.');
    if (flag === '--checkout') checkout = resolve(value);
    if (flag === '--profile') profile = value;
    if (flag === '--samples') samples = Number(value);
  }
  if (profile !== 'all' && !Object.hasOwn(profiles, profile)) throw new Error('--profile must be small, large, or all.');
  if (!validSamples(samples)) throw new Error('--samples must be an integer from 1 to 15.');

  execFileSync(process.execPath, ['scripts/dist-fresh.mjs'], { cwd: checkout, stdio: ['ignore', 'ignore', 'inherit'] });
  const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
  const build = { revision: git('rev-parse', 'HEAD'), uncommittedBuildInputs:
    git('status', '--porcelain', '--', 'src', 'package.json', 'package-lock.json', 'tsconfig.json') !== '' };
  const environment = { node: process.version, platform: process.platform, arch: process.arch, osRelease: release(),
    cpuModel: cpus()[0]?.model ?? null, availableParallelism: availableParallelism(), totalMemoryBytes: totalmem() };
  // Keep the measured workers comparable without reporting potentially private runtime flags.
  const workerEnv = { ...process.env, NODE_OPTIONS: '' };
  const dir = mkdtempSync(join(tmpdir(), 'okproof-bench-'));
  try {
    const fixtures = {};
    const measurements = [];
    for (const size of profile === 'all' ? Object.keys(profiles) : [profile]) {
      const fixtureDir = join(dir, size);
      fixtures[size] = makeFixture(fixtureDir, profiles[size]);
      for (const workload of workloads) {
        const output = execFileSync(process.execPath, [script, '--worker', checkout, fixtureDir, size, workload, String(samples)], { encoding: 'utf8', env: workerEnv });
        measurements.push(JSON.parse(output));
      }
    }
    return JSON.stringify({ schemaVersion, validationContract, build, environment, samples, fixtures, measurements }, null, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

try {
  const args = process.argv.slice(2);
  if (args[0] === '--worker') {
    const [, checkout, dir, profile, workload, samples] = args;
    console.log(JSON.stringify(await measure(checkout, dir, profile, workload, Number(samples))));
  } else {
    console.log(report(args));
  }
} catch (error) {
  console.error('Benchmark: ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 2;
}
