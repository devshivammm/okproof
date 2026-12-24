// Supply chain: the Action runs the published, attested package; init writes pinned references.
// Nothing here uses the network: the npm calls are replaced by a recording fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { okproofActionRef, packageVersion, pinnedNpx, releaseCommit, RELEASE_COMMIT } from '../src/release-info.js';
import { workflowFor, workflowsFor } from '../src/init.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const load = (name: string) => import(pathToFileURL(join(root, 'scripts', name)).href);
const runtime = await load('action-runtime.mjs');
const stampMod = await load('stamp-release.mjs');
const SHA = '0123456789abcdef0123456789abcdef01234567';

test('release-info: a placeholder or malformed commit is "unknown"; a 40-hex sha is known', () => {
  assert.equal(releaseCommit('__OKPROOF_RELEASE_COMMIT__'), undefined);
  assert.equal(releaseCommit('abc123'), undefined);
  assert.equal(releaseCommit(SHA.toUpperCase()), undefined);
  assert.equal(releaseCommit(`${SHA}\n`), undefined);
  assert.equal(releaseCommit(SHA), SHA);
  // The repository build is never stamped, or the fallback path would be untested in CI.
  assert.equal(releaseCommit(RELEASE_COMMIT), undefined);
});

test('okproofActionRef: SHA pin with a version comment, or v0 with a pin-me comment', () => {
  const pinned = okproofActionRef({ commit: SHA, version: '0.3.0' });
  assert.equal(pinned.uses, `okproof/okproof@${SHA} # v0.3.0`);
  assert.deepEqual(pinned.comments, []);
  assert.equal(pinned.pinned, true);
  const unknown = okproofActionRef({ commit: 'nope', version: '0.3.0' });
  assert.equal(unknown.uses, 'okproof/okproof@v0');
  assert.equal(unknown.pinned, false);
  assert.ok(unknown.comments.every((c) => c.startsWith('#')));
  assert.match(unknown.comments.join('\n'), /Pin this to a full commit SHA/);
});

test('workflowFor writes the SHA pin when the commit is known, and valid-looking YAML lines', () => {
  const yml = workflowFor('vitest', okproofActionRef({ commit: SHA, version: '0.3.0' }));
  assert.match(yml, new RegExp(`uses: okproof/okproof@${SHA} # v0\\.3\\.0\\n`));
  assert.doesNotMatch(yml, /okproof@v0/);
  const fallback = workflowFor('vitest', okproofActionRef({ commit: undefined, version: '0.3.0' }));
  const lines = fallback.split('\n');
  const at = lines.findIndex((l) => l.includes('uses: okproof/okproof@v0'));
  assert.ok(at > 0);
  assert.match(lines[at - 5]!, /^ {6}# Tags can be moved/); // comments sit above the step, indented with it
  assert.equal(lines[at - 3]!.trim(), '# (the release page and the tag list show each release commit).');
});

test('pinnedNpx names an exact version, and package.json agrees', () => {
  assert.equal(pinnedNpx('1.2.3'), 'npx okproof@1.2.3');
  assert.match(packageVersion(), /^\d+\.\d+\.\d+/);
});

test('stamp-release replaces the placeholder once, and only with a full sha', async () => {
  const src = await readFile(join(root, 'src', 'release-info.ts'), 'utf8');
  assert.equal(src.split(stampMod.PLACEHOLDER).length - 1, 1, 'exactly one placeholder in src/release-info.ts');
  const out = stampMod.stamp(src, SHA);
  assert.ok(out.includes(`'${SHA}'`));
  assert.ok(!out.includes(stampMod.PLACEHOLDER));
  assert.throws(() => stampMod.stamp(src, 'abc'), /40-character/);
  assert.throws(() => stampMod.stamp(src, SHA.toUpperCase()), /40-character/);
  assert.throws(() => stampMod.stamp(out, SHA), /no release placeholder/);
});

test('action runtime: only an exact MAJOR.MINOR.PATCH version is accepted', () => {
  assert.equal(runtime.exactVersion('{"version":"0.3.0"}'), '0.3.0');
  for (const bad of ['{"version":"0.3.0-rc.1"}', '{"version":"^0.3.0"}', '{"version":"latest"}', '{"version":"0.3"}', '{"version":"0.3.0 && x"}', '{}', 'not json']) {
    assert.throws(() => runtime.exactVersion(bad), /./, bad);
  }
});

interface Call {
  cmd: string;
  args: string[];
  cwd?: string;
}

/** A fake npm: records calls, answers `view`, and "installs" a package on `install`. */
function fakeNpm(version: string, opts: { view?: string; auditFails?: boolean } = {}) {
  const calls: Call[] = [];
  const exec = (cmd: string, args: string[], o: { cwd?: string } = {}) => {
    calls.push({ cmd, args, cwd: o.cwd });
    const sub = args[2];
    if (sub === 'view') return { status: 0, stdout: opts.view ?? JSON.stringify(version), stderr: '' };
    if (sub === 'install') {
      return { status: 0, stdout: '', stderr: '' };
    }
    if (sub === 'audit') return opts.auditFails ? { status: 1, stdout: '', stderr: 'signature mismatch' } : { status: 0, stdout: 'audited', stderr: '' };
    return { status: 1, stdout: '', stderr: 'unexpected' };
  };
  return { calls, exec };
}

async function arena(version: string) {
  const base = await mkdtemp(join(tmpdir(), 'okproof-rt-'));
  const actionPath = join(base, 'action');
  const workDir = join(base, 'work');
  await mkdir(join(actionPath, 'dist'), { recursive: true });
  await writeFile(join(actionPath, 'dist', 'stale.js'), 'old');
  await mkdir(workDir, { recursive: true });
  return { actionPath, workDir, version };
}

/** Materialises the package the fake `npm install` is supposed to have fetched. */
async function installFiles(workDir: string, version: string, withCli = true) {
  const pkg = join(workDir, 'runtime', 'node_modules', 'okproof');
  await mkdir(join(pkg, 'dist', 'src'), { recursive: true });
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'okproof', version }));
  if (withCli) await writeFile(join(pkg, 'dist', 'src', 'cli.js'), '// cli');
}

test('published runtime: view, install, audit signatures (same prefix, pinned registry), then swap dist', async () => {
  const a = await arena('0.3.0');
  const npm = fakeNpm('0.3.0');
  // The fake install drops the package files where `npm install` would, before verification reads them.
  const exec = (cmd: string, args: string[], o: { cwd?: string }) => {
    const r = npm.exec(cmd, args, o);
    if (args[2] === 'install') {
      const pkg = join(o.cwd!, 'node_modules', 'okproof');
      mkdirSync(join(pkg, 'dist', 'src'), { recursive: true });
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'okproof', version: '0.3.0' }));
      writeFileSync(join(pkg, 'dist', 'src', 'cli.js'), '// cli');
    }
    return r;
  };
  runtime.installPublished({ version: '0.3.0', actionPath: a.actionPath, workDir: a.workDir, exec, log: () => {} });

  assert.deepEqual(
    npm.calls.map((c) => c.args.slice(2, 4).join(' ')),
    ['view okproof@0.3.0', 'install --ignore-scripts', 'audit signatures'],
  );
  for (const c of npm.calls) {
    assert.equal(c.cmd, 'npm');
    assert.deepEqual(c.args.slice(0, 2), ['--registry', 'https://registry.npmjs.org/'], 'registry is explicit, so a workspace .npmrc cannot redirect it');
  }
  const install = npm.calls.find((c) => c.args[2] === 'install')!;
  assert.ok(install.args.includes('okproof@0.3.0') && install.args.includes('--ignore-scripts'));
  const audit = npm.calls.find((c) => c.args[2] === 'audit')!;
  assert.equal(audit.cwd, install.cwd, 'the audited folder is the folder that was installed and is run');
  assert.ok(existsSync(join(a.actionPath, 'dist', 'src', 'cli.js')));
  assert.ok(!existsSync(join(a.actionPath, 'dist', 'stale.js')), 'old dist is replaced, not merged');
  assert.ok(!npm.calls.some((c) => c.args.includes('ci') || c.args.includes('build')), 'never builds from source');
});

test('published runtime: a version that is not on npm stops the job; no install, no fallback build', async () => {
  const a = await arena('9.9.9');
  const npm = fakeNpm('9.9.9', { view: '' });
  assert.throws(() => runtime.installPublished({ version: '9.9.9', actionPath: a.actionPath, workDir: a.workDir, exec: npm.exec, log: () => {} }), /not published on npm/);
  assert.equal(npm.calls.length, 1);
  assert.ok(existsSync(join(a.actionPath, 'dist', 'stale.js')), 'dist untouched on failure');
});

test('published runtime: a failed signature audit stops the job and leaves dist alone', async () => {
  const a = await arena('0.3.0');
  const npm = fakeNpm('0.3.0', { auditFails: true });
  await installFiles(a.workDir, '0.3.0');
  assert.throws(() => runtime.installPublished({ version: '0.3.0', actionPath: a.actionPath, workDir: a.workDir, exec: npm.exec, log: () => {} }), /npm audit signatures failed[\s\S]*signature mismatch/);
  assert.ok(existsSync(join(a.actionPath, 'dist', 'stale.js')));
  assert.ok(!npm.calls.some((c) => c.args.includes('build')));
});

test('published runtime: an installed version that differs, or a package without a CLI, is refused', async () => {
  const a = await arena('0.3.0');
  await installFiles(a.workDir, '0.2.0');
  assert.throws(() => runtime.installPublished({ version: '0.3.0', actionPath: a.actionPath, workDir: a.workDir, exec: fakeNpm('0.3.0').exec, log: () => {} }), /is not 0\.3\.0/);
  const b = await arena('0.3.0');
  await installFiles(b.workDir, '0.3.0', false);
  assert.throws(() => runtime.installPublished({ version: '0.3.0', actionPath: b.actionPath, workDir: b.workDir, exec: fakeNpm('0.3.0').exec, log: () => {} }), /no dist\/src\/cli\.js/);
});

test('main rejects an unknown runtime value', () => {
  assert.throws(() => runtime.main({ RUNTIME: 'cache', GITHUB_ACTION_PATH: root }), /must be "published" or "source"/);
});

test('action.yml defaults to the published runtime; the self-test builds from source', async () => {
  const yml = await readFile(join(root, 'action.yml'), 'utf8');
  assert.match(yml, /\n {2}runtime:[\s\S]*?default: published/);
  assert.match(yml, /RUNTIME: \$\{\{ inputs\.runtime \}\}/);
  assert.doesNotMatch(yml, /npm ci --ignore-scripts/, 'consumers no longer npm ci the dev dependencies');
  const selfTest = await readFile(join(root, '.github', 'workflows', 'self-test.yml'), 'utf8');
  assert.match(selfTest, /runtime: source/);
});

test('release workflow: tests run before the commit is stamped, and publish does not re-run them', async () => {
  const yml = await readFile(join(root, '.github', 'workflows', 'release.yml'), 'utf8');
  const testAt = yml.indexOf('- run: npm test');
  const stampAt = yml.indexOf('node scripts/stamp-release.mjs');
  const packAt = yml.indexOf('node scripts/pack-smoke.mjs --runner-matrix --retain-tarball');
  assert.ok(testAt > 0 && stampAt > testAt, 'npm test must run before the release commit is stamped');
  assert.ok(packAt > stampAt, 'the package must be packed after it is stamped and rebuilt');
  assert.match(yml, /npm publish [^\n]*--ignore-scripts/, 'publish must not run prepublishOnly on the stamped tree');
});

test('action.yml: the E4 base comparison covers every proof folder, not only dir', async () => {
  const yml = await readFile(join(root, 'action.yml'), 'utf8');
  const start = yml.indexOf('name: Compare proof folder with the base branch');
  assert.ok(start > 0);
  const step = yml.slice(start, yml.indexOf('- name:', start + 10));
  assert.match(step, /PROOF_DIRS: \$\{\{ inputs\.proof-dirs \}\}/, 'the step must receive proof-dirs');
  assert.match(step, /\$\{PROOF_DIRS:-\$DIR\}/, 'it must iterate proof-dirs, falling back to dir');
  assert.match(step, /git diff --quiet "\$base_sha" HEAD -- "\$d"/, 'it must diff each folder against the commit it reported');
  assert.doesNotMatch(step, /git diff --quiet FETCH_HEAD/, 'FETCH_HEAD can move after the sha is reported');
});

test('split workflows pin okproof to the release sha, and every action to a full sha', () => {
  const { tests, gate } = workflowsFor({ runner: 'playwright', ref: okproofActionRef({ commit: SHA, version: '0.4.0' }) });
  assert.match(gate, new RegExp(`uses: okproof/okproof@${SHA} # v0\\.4\\.0\\n`));
  for (const yml of [tests, gate]) for (const m of yml.matchAll(/uses: (S+)/g)) assert.match(m[1]!, /@[0-9a-f]{40}$/);
});

test('init workflow can publish the check run (checks: write)', () => {
  const yml = workflowFor('playwright', okproofActionRef({ commit: SHA, version: '0.4.0' }));
  assert.match(yml, /checks: write/);
});

test('action.yml: the criteria guard is wired from the base step to the gate, with a label override', async () => {
  const yml = await readFile(join(root, 'action.yml'), 'utf8');
  assert.match(yml, /criteria-guard:/);
  assert.match(yml, /echo "sha=\$\(git rev-parse FETCH_HEAD\)" >> "\$GITHUB_OUTPUT"/);
  assert.match(yml, /BASE_SHA: \$\{\{ steps\.base\.outputs\.sha \}\}/);
  assert.match(yml, /contains\(github\.event\.pull_request\.labels\.\*\.name, 'okproof-criteria-change'\)/);
  assert.match(yml, /extra\+=\(--base "\$BASE_SHA"\)/);
  assert.match(yml, /extra\+=\(--allow-criteria-change\)/);
});

test('action.yml: the reviewer table step runs before the gate and cannot fail the job', async () => {
  const yml = await readFile(join(root, 'action.yml'), 'utf8');
  const table = yml.indexOf('name: Reviewer table');
  const gate = yml.indexOf('name: Gate');
  assert.ok(table > 0 && table < gate, 'the table is written before the gate can stop the job');
  const step = yml.slice(table, gate);
  assert.match(step, /\|\| echo "::notice::okproof: the reviewer table could not be built/);
  assert.match(step, /GITHUB_STEP_SUMMARY/);
  assert.match(yml, /reviewer-table:/);
});

test('action.yml: the criteria guard fails closed when the base cannot be fetched, and the review step uses the gate policy', async () => {
  const yml = await readFile(join(root, 'action.yml'), 'utf8');
  assert.match(yml, /BASE_REF: \$\{\{ inputs\.base-ref \}\}/);
  assert.match(yml, /\[ -z "\$BASE_SHA" \]/);
  assert.match(yml, /::error::okproof: a guard \(criteria-guard or tamper-guard\) is on/);
  assert.match(yml, /::warning::okproof: could not fetch the base branch/);
  const table = yml.indexOf('name: Reviewer table');
  const step = yml.slice(table, yml.indexOf('name: Gate'));
  assert.match(step, /policy=\(--min-level "\$\{MIN_LEVEL:-E2\}"\)/);
  assert.match(step, /--proof-matches-base/);
  assert.match(step, /OKPROOF_ALLOW_QUARANTINED/);
});

test('init workflow runs on label changes so the criteria override takes effect', () => {
  const yml = workflowFor('playwright', okproofActionRef({ commit: SHA, version: '0.4.0' }));
  assert.match(yml, /types: \[opened, synchronize, reopened, labeled, unlabeled\]/);
});

test('release.yml: the MCP registry job waits for npm to show the version before it publishes', async () => {
  const yml = await readFile(join(root, '.github', 'workflows', 'release.yml'), 'utf8');
  const job = yml.slice(yml.indexOf('mcp-registry:'));
  const wait = job.indexOf('Wait until npm shows this version');
  const login = job.indexOf('./mcp-publisher login');
  const publish = job.indexOf('./mcp-publisher publish');
  assert.ok(wait > 0, 'there is a wait step');
  assert.ok(wait < login && login < publish, 'it runs before the login and the publish');
  assert.match(job, /registry\.npmjs\.org\/\$name\/\$version/, 'it asks the registry for this exact version');
  assert.match(job, /exit 1/, 'it fails the job if the version never appears');
  const waitStep = job.slice(wait, login);
  assert.match(waitStep, /--max-time 20/, 'each request has a timeout, so a stalled connection cannot hang the step');
  assert.match(waitStep, /--connect-timeout/, 'and a connect timeout');
  assert.match(waitStep, /timeout-minutes: 15/, 'the step itself has a hard cap');
});

test('runtime: source is refused on pull_request_target and workflow_run, allowed on pull_request and with the explicit opt-out', () => {
  for (const event of ['pull_request_target', 'workflow_run']) {
    assert.throws(() => runtime.assertSourceRuntimeAllowed({ GITHUB_EVENT_NAME: event }), new RegExp(event));
    assert.doesNotThrow(() => runtime.assertSourceRuntimeAllowed({ GITHUB_EVENT_NAME: event, OKPROOF_ALLOW_SOURCE_RUNTIME: '1' }));
  }
  for (const event of ['pull_request', 'push', '', undefined]) {
    assert.doesNotThrow(() => runtime.assertSourceRuntimeAllowed({ GITHUB_EVENT_NAME: event }));
  }
  assert.throws(() => runtime.main({ RUNTIME: 'source', GITHUB_EVENT_NAME: 'pull_request_target' }), /not allowed/, 'main refuses before it builds anything');
});

test('launcher CI: build and check the Python package from a hash-locked toolchain', async () => {
  const ci = await readFile(join(root, '.github/workflows/ci.yml'), 'utf8');
  const launcher = ci.slice(ci.indexOf('\n  launchers:'));
  assert.match(launcher, /uses: actions\/setup-python@[0-9a-f]{40}\b/);
  assert.match(launcher, /python-version: ['"]3\.12['"]/);
  assert.match(launcher, /python -m venv /);
  assert.match(launcher, /-m pip .*\binstall\b.*--require-hashes.*--only-binary=:all:.*-r requirements-ci\.txt/);
  assert.match(launcher, /-m build --no-isolation/);
  assert.match(launcher, /-m twine check dist\/\*/);
  assert.match(launcher, /-m unittest -v/);
  const lock = await readFile(join(root, 'packaging/pypi/requirements-ci.txt'), 'utf8');
  for (const line of lock.split('\n').filter((l) => l.trim() && !l.startsWith('#'))) {
    assert.match(line, /^[\w.-]+==[\w.+-]+ --hash=sha256:[0-9a-f]{64}$/);
  }
  for (const tool of ['build', 'setuptools', 'twine']) {
    assert.match(lock, new RegExp(`^${tool}==`, 'm'));
  }
});
