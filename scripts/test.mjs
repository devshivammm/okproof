// Runs the compiled tests the same way on Node 20 and 22, Windows and Linux.
// `--coverage` adds Node's built-in coverage report (no dependency, no threshold): it only prints.
//
// A test file that fails is run once more on its own (only the files that failed, not the whole suite). A file that
// passes the second time is reported as FLAKY, loudly, in the log and the job summary, and does not fail the run; a
// file that fails twice fails it. Set OKPROOF_NO_RETRY=1 to turn the retry off (use it when fixing a flaky test).
import { readdirSync, readFileSync, writeFileSync, appendFileSync, rmSync, mkdtempSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const dir = join('dist', 'test');
// A contributor convenience only. Deterministic core contracts, no browser,
// native-package install, large streaming fixture or timing-sensitive suite.
const FAST_TESTS = ['ledger', 'taghash', 'formats', 'ctrf', 'junit-status', 'retry-history', 'results-budget', 'ledger-boundary', 'cli-required-values'];
if (process.argv.includes('--fast')) {
  if (process.argv.includes('--coverage')) {
    console.error('The non-release --fast subset cannot be used with --coverage.');
    process.exit(1);
  }
  const selected = FAST_TESTS.map((name) => join(dir, `${name}.test.js`));
  if (selected.length === 0) {
    console.error('The fast contributor subset is empty.');
    process.exit(1);
  }
  for (const file of selected) {
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size === 0) throw new Error('not a non-empty regular file');
    } catch {
      console.error(`Missing or empty compiled fast test: ${file}. Run npm run build first.`);
      process.exit(1);
    }
  }
  console.log(`Non-release fast contributor subset: ${selected.length} test files (no retries). Run npm test before review.`);
  const run = spawnSync(process.execPath, ['--test', ...selected], { stdio: 'inherit' });
  if (run.status === null || run.signal) console.error('Fast contributor test run stopped before completion.');
  process.exit(run.status ?? 1);
}

const files = readdirSync(dir).filter((f) => f.endsWith('.test.js')).map((f) => join(dir, f));
if (files.length === 0) {
  console.error(`No compiled tests in ${dir}. Run npm run build first.`);
  process.exit(1);
}
const coverage = process.argv.includes('--coverage') ? ['--experimental-test-coverage'] : [];
const retry = process.env.OKPROOF_NO_RETRY !== '1' && coverage.length === 0;
const reporter = new URL('./failed-files-reporter.mjs', import.meta.url).href;
const tmp = mkdtempSync(join(tmpdir(), 'okproof-test-'));
const failedList = join(tmp, 'failed.txt');
writeFileSync(failedList, '');

const reporters = retry
  ? ['--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${reporter}`, `--test-reporter-destination=${join(tmp, 'ignored.txt')}`]
  : [];
const first = spawnSync(process.execPath, ['--test', ...coverage, ...reporters, ...files], { stdio: 'inherit', env: { ...process.env, OKPROOF_FAILED_FILES: failedList } });
let status = first.status ?? 1;

if (first.signal || first.status === null) {
  // Killed (a timeout, out of memory, a signal): the suite did not finish, so a pass on retry of the files recorded so
  // far would hide the tests that never ran. Never retry an incomplete run.
  console.error(`
The test run was stopped by ${first.signal ?? 'a signal'} before it finished, so it is not retried.`);
  status = 1;
} else if (status !== 0 && retry) {
  const failed = [...new Set(readFileSync(failedList, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean))];
  if (failed.length === 0) {
    console.error('\nThe run failed but no failing test file was recorded, so nothing is retried.');
  } else {
    console.error(`\nRetrying ${failed.length} failed test file(s) once: ${failed.join(', ')}`);
    const second = spawnSync(process.execPath, ['--test', ...failed], { stdio: 'inherit' });
    if (second.status === 0) {
      const note = `FLAKY: passed on retry, failed the first time: ${failed.join(', ')}`;
      console.error(`\n${note}\nThis is a flaky test. Fix it; the run is not failed because of it.`);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Flaky test\n${note}\n`);
      if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Flaky test::${note}`);
      status = 0;
    } else {
      console.error('\nThe retry failed too, so this is a real failure.');
      status = second.status ?? 1;
    }
  }
}
rmSync(tmp, { recursive: true, force: true });
process.exit(status);
