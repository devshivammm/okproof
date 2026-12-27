// Packs the package exactly as `npm publish` would, extracts the tarball into a
// temp dir, then runs the packed CLI and imports every export path. With
// --runner-matrix, also installs that tarball in clean consumer projects.
// --retain-tarball <file> keeps the same tested bytes only after every check passes.
// Run `npm run build` first (`npm test` does). Exits non-zero on any failure.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runAgentDiscovery } from './agent-discovery-smoke.mjs';

const failures = [];
const fail = (msg) => {
  failures.push(msg);
  console.error(`FAIL ${msg}`);
};
const ok = (msg) => console.log(`ok   ${msg}`);

function run(cmd, args, opts = {}) {
  // npm is npm.cmd on Windows and needs a shell; node and tar do not.
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell: cmd === 'npm' && process.platform === 'win32', ...opts });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error };
}

const root = process.cwd();
const retainAt = process.argv.indexOf('--retain-tarball');
const retain = retainAt >= 0 ? process.argv[retainAt + 1] : undefined;
if (retainAt >= 0 && (!retain || retain.startsWith('-'))) {
  console.error('--retain-tarball needs a destination file');
  process.exit(2);
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
if (!existsSync(join(root, 'dist', 'src', 'cli.js'))) {
  console.error('dist/ is missing. Run `npm run build` first.');
  process.exit(1);
}

const work = mkdtempSync(join(tmpdir(), 'okproof-smoke-'));
try {
  // 1. npm pack (scripts off: we pack what was built, and avoid recursion).
  const packDir = join(work, 'pack');
  mkdirSync(packDir);
  const pack = run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', packDir], { cwd: root });
  if (pack.status !== 0) {
    console.error(pack.stderr || pack.error);
    throw new Error('npm pack failed');
  }
  const info = JSON.parse(pack.stdout)[0];
  const archive = join(packDir, info.filename);
  const testedDigest = digest(readFileSync(archive));
  ok(`packed ${info.filename} (${info.files.length} files, ${(info.size / 1024).toFixed(1)} kB)`);
  const packed = new Set(info.files.map((f) => f.path));
  for (const want of ['package.json', 'README.md', 'LICENSE', 'NOTICE', 'TRADEMARK.md', 'dist/src/cli.js', 'integrations/pytest/okproof_pytest.py', 'skills/okproof/SKILL.md', 'skills/okproof/hooks/okproof-stop.mjs', 'skills/okproof/hooks/okproof-protect.mjs']) {
    if (!packed.has(want)) fail(`tarball is missing ${want}`);
  }
  for (const path of packed) {
    if (path.startsWith('src/') || path.startsWith('test/') || path.startsWith('.github/') || path.startsWith('dist/test/') || path.startsWith('editors/') || path === 'server.json') {
      fail(`tarball contains ${path}, which should not ship`);
    }
  }

  // The registry manifest is checked in the repository, not shipped; it must match package.json.
  const sj = run(process.execPath, [join(root, 'scripts', 'check-server-json.mjs'), root]);
  if (sj.status !== 0) fail('server.json check: ' + sj.stderr);
  else ok('server.json matches package.json');

  // 2. Extract. A relative archive name and cwd avoid drive-letter trouble in tar on Windows.
  const outDir = join(work, 'extracted');
  mkdirSync(outDir);
  const tar = run('tar', ['-xzf', join('..', 'pack', info.filename)], { cwd: outDir });
  if (tar.status !== 0) {
    console.error(tar.stderr || tar.error);
    throw new Error('could not extract the tarball');
  }
  const pkgDir = join(outDir, 'package');
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  if (Object.keys(pkg.dependencies ?? {}).length > 0) fail('package has runtime dependencies');

  // 3. bin and exports must point at files that exist in the tarball.
  const cli = join(pkgDir, pkg.bin.okproof);
  if (!existsSync(cli)) fail(`bin.okproof points at missing ${pkg.bin.okproof}`);
  if (!readFileSync(cli, 'utf8').startsWith('#!/usr/bin/env node')) fail('bin.okproof has no node shebang');
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    for (const [cond, rel] of Object.entries(target)) {
      if (!existsSync(join(pkgDir, rel))) fail(`exports["${subpath}"].${cond} points at missing ${rel}`);
    }
  }
  if (!existsSync(join(pkgDir, pkg.main))) fail(`main points at missing ${pkg.main}`);
  if (!existsSync(join(pkgDir, pkg.types))) fail(`types points at missing ${pkg.types}`);

  // 4. Run the packed CLI against a temp fixture. The cwd is the fixture, not the repo.
  const project = join(work, 'project');
  mkdirSync(join(project, '.okproof'), { recursive: true });
  writeFileSync(
    join(project, '.okproof', '1.md'),
    '## #1 Smoke test\n- [ ] A visitor can sign in\n- [ ] A visitor can sign out\n',
  );
  // Start from a clean environment. Real CI runners set many GITHUB_* variables
  // (GITHUB_OUTPUT makes the Action scripts write to a file, not stdout, and
  // GITHUB_ACTIONS turns on comment publishing), which must not leak into the smoke checks.
  // Only what a plain `node` run needs: nothing that looks like a token or credential is passed on.
  const KEEP = new Set(['PATH', 'HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'LANG', 'LC_ALL', 'APPDATA', 'LOCALAPPDATA']);
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (KEEP.has(key.toUpperCase()) && value !== undefined) env[key] = value;
  }
  env.OKPROOF_NO_COMMENT = '1';
  const cliRun = (...args) => run(process.execPath, [cli, ...args], { cwd: project, env });
  const expect = (label, r, code, mustInclude) => {
    if (r.status !== code) fail(`${label}: exit ${r.status}, wanted ${code}\n${r.stdout}${r.stderr}`);
    else if (mustInclude && !(r.stdout + r.stderr).includes(mustInclude)) fail(`${label}: output lacks "${mustInclude}"\n${r.stdout}${r.stderr}`);
    else ok(`${label} -> exit ${code}`);
  };

  expect('okproof check', cliRun('check'), 0, '[okproof:1.1]');
  expect('okproof gate with no ledger', cliRun('gate'), 1);
  expect('okproof (unknown command)', cliRun('nonsense'), 2);
  const installedCapabilities = cliRun('capabilities', '--json');
  assert.equal(installedCapabilities.status, 0, installedCapabilities.stderr);
  assert.equal(installedCapabilities.stderr, '');
  const capability = JSON.parse(installedCapabilities.stdout);
  assert.equal(capability.version, pkg.version);
  const mainHelp = cliRun('--help');
  const helpCommands = [...new Set([...mainHelp.stdout.matchAll(/^  okproof ([a-z][a-z0-9-]*)(?: |$)/gm)].map((match) => match[1]))];
  assert.deepEqual(capability.commands.map((entry) => entry.name), helpCommands);
  const dispatched = [...new Set([...readFileSync(cli, 'utf8').matchAll(/(?:\bcmd|\bargv\[0\])\s*===\s*['"]([a-z][a-z0-9-]*)['"]/g)]
    .map((match) => match[1]))].sort();
  assert.deepEqual([...helpCommands].sort(), dispatched);

  const gateCapability = capability.commands.find((entry) => entry.name === 'gate');
  assert.ok(gateCapability.options.includes('--results') && gateCapability.options.includes('--sarif'));
  assert.deepEqual(gateCapability.effects, ['read', 'write', 'run', 'network']);
  ok('packed capability inventory matches shipped CLI help and version');


  const junit = (second) => `<?xml version="1.0"?>
<testsuites><testsuite name="smoke" tests="2">
  <testcase classname="auth" name="sign in [okproof:1.1]"/>
  ${second}
</testsuite></testsuites>
`;
  writeFileSync(join(project, 'partial.xml'), junit('<testcase classname="auth" name="sign out [okproof:1.2]"><failure message="boom"/></testcase>'));
  expect('okproof ingest (one failing)', cliRun('ingest', 'partial.xml'), 0);
  expect('okproof gate with a failed criterion', cliRun('gate'), 1);

  writeFileSync(join(project, 'all.xml'), junit('<testcase classname="auth" name="sign out [okproof:1.2]"/>'));
  expect('okproof ingest (all passing)', cliRun('ingest', 'all.xml'), 0);
  expect('okproof gate with every criterion met', cliRun('gate'), 0);
  const runMcp = (input) => run(process.execPath, [cli, 'mcp'], { cwd: project, env, input, timeout: 10_000 });
  const discovery = runAgentDiscovery(cliRun, runMcp, project);
  ok(`offline agent discovery [okproof:230.1]: ${discovery.selected}/${discovery.supported} selections, ${discovery.abstained}/${discovery.unsupported} abstentions, ${discovery.firstRead}/${discovery.supported} first read-only calls`);


  const robotProof = join(project, 'robot-proof');
  mkdirSync(robotProof);
  writeFileSync(join(robotProof, '41.md'), '## #41 Normalize labels\n- [ ] {#alpha} Lowercase labels\n- [ ] {#beta} Keep labels unique\n');
  copyFileSync(join(root, 'test', 'fixtures', 'robot-json', 'native.json'), join(project, 'robot-result.json'));
  const robotGate = cliRun('gate', '--dir', 'robot-proof', '--results', 'robot-result.json', '--format', 'robot-json', '--json');
  assert.equal(robotGate.status, 0, robotGate.stdout + robotGate.stderr);
  assert.ok(JSON.parse(robotGate.stdout).ok);
  ok('packed gate reads a genuine native Robot result');

  // The Action's helper scripts import ../dist/src/*. On consumer runs that dist is the published
  // package's, so run them against the extracted tarball (this is the offline proof for runtime: published).
  mkdirSync(join(pkgDir, 'scripts'));
  for (const name of ['action-outputs.mjs', 'action-linked-issues.mjs', 'action-proof-links.mjs']) {
    writeFileSync(join(pkgDir, 'scripts', name), readFileSync(join(root, 'scripts', name), 'utf8'));
  }
  const outputs = run(process.execPath, [join(pkgDir, 'scripts', 'action-outputs.mjs')], { cwd: project, env: { ...env, DIR: '.okproof' } });
  if (outputs.status !== 0 || !outputs.stdout.includes('proven=true')) fail(`action-outputs.mjs against the packed dist: expected proven=true
${outputs.stdout}${outputs.stderr}`);
  else ok('action-outputs.mjs runs against the packed dist (proven=true)');
  const linked = run(process.execPath, [join(pkgDir, 'scripts', 'action-linked-issues.mjs')], { cwd: project, env: { ...env, SYNC: 'off', DIR: '.okproof' } });
  if (linked.status !== 0) fail(`action-linked-issues.mjs against the packed dist exited ${linked.status}
${linked.stdout}${linked.stderr}`);
  else ok('action-linked-issues.mjs runs against the packed dist');

  // A proof file edited after the ledger was written must not pass.
  writeFileSync(join(project, '.okproof', '1.md'), '## #1 Smoke test\n- [ ] A visitor can sign in\n- [ ] A visitor can sign out\n- [ ] A visitor can reset a password\n');
  expect('okproof gate with a stale ledger', cliRun('gate'), 1, 'STALE');

  // 4b. A stamped build (the release workflow sets RELEASE_SHA after stamp-release.mjs): the packed build must carry the
  // release commit, answer --version, and print it in the workflow okproof init writes. The tests ran on the unstamped
  // tree, so this is the only check of the bytes that get published.
  const stamped = process.env.RELEASE_SHA;
  if (stamped !== undefined && stamped !== '') {
    if (!/^[0-9a-f]{40}$/.test(stamped)) fail('RELEASE_SHA is not a 40-character hex commit id');
    else {
      const info = readFileSync(join(pkgDir, 'dist', 'src', 'release-info.js'), 'utf8');
      if (!info.includes(stamped)) fail('the packed build does not carry the release commit');
      else if (info.includes('__OKPROOF_RELEASE_COMMIT__') && !info.includes(`'${stamped}'`)) fail('the release placeholder is still in the packed build');
      else ok('the packed build carries the release commit');
      const version = run(process.execPath, [cli, '--version'], { cwd: project, env });
      if (version.status !== 0 || !version.stdout.includes(pkg.version)) fail(`packed okproof --version: ${version.stdout}${version.stderr}`);
      else ok(`packed okproof --version prints ${pkg.version}`);
      const init = run(process.execPath, [cli, 'init', '--workflow', '--yes'], { cwd: project, env });
      let workflow = '';
      try {
        workflow = readFileSync(join(project, '.github', 'workflows', 'okproof.yml'), 'utf8');
      } catch {
        /* reported below */
      }
      if (init.status !== 0 || !workflow.includes(`okproof/okproof@${stamped}`)) fail(`okproof init --workflow does not pin the release commit
${init.stdout}${init.stderr}`);
      else ok('okproof init --workflow pins the release commit');
    }
  }

  // Test the package as a consumer would install it, using the same release tarball
  // as the checks above. The matrix runs on Ubuntu in CI and before publish.
  if (process.argv.includes('--runner-matrix')) {
    const fixtures = join(root, 'test', 'fixtures', 'pack-runners');
    const runners = [
      { name: 'node-junit', file: 'signal.test.mjs', cmd: process.execPath, args: ['--test', '--test-reporter=junit'], results: 'results.xml' },
      { name: 'perl-tap', file: 'signal.t', cmd: 'perl', args: [], results: 'results.tap' },
    ];
    for (const { name, file, cmd, args, results } of runners) {
      const cwd = join(work, name);
      mkdirSync(cwd);
      for (const source of [file, 'issue.md']) copyFileSync(join(fixtures, source), join(cwd, source));
      writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name, private: true, scripts: { okproof: 'okproof' } }));
      const userconfig = join(cwd, 'user.npmrc');
      const globalconfig = join(cwd, 'global.npmrc');
      writeFileSync(userconfig, '');
      writeFileSync(globalconfig, '');
      const clean = { ...env, npm_config_userconfig: userconfig, npm_config_globalconfig: globalconfig, npm_config_cache: join(cwd, '.npm-cache') };
      const requireExit = (label, result, status = 0) => {
        assert.ifError(result.error);
        assert.equal(result.status, status, `${name}: ${label} (expected exit ${status})\n${result.stdout}${result.stderr}`);
        return result.stdout;
      };
      // The optional model peer is deliberately not installed or resolved.
      requireExit('offline tarball install', run('npm', [
        'install', '--offline', '--ignore-scripts', '--legacy-peer-deps', '--no-audit', '--no-fund',
        '--no-package-lock', join('..', 'pack', info.filename),
      ], { cwd, env: clean }));
      const installed = JSON.parse(readFileSync(join(cwd, 'node_modules', 'okproof', 'package.json'), 'utf8'));
      assert.equal(installed.version, pkg.version, `${name}: npm installed the wrong package version`);
      const consumerCli = (...args) => run('npm', ['run', '--silent', 'okproof', '--', ...args], { cwd, env: clean });
      requireExit('import issue criteria', consumerCli('sync', '--issue', '1', '--title', 'Signal adjustment', '--body-file', 'issue.md', '--positional-ids'));

      if (name === 'node-junit') {
        // No package type, loaders, explicit test files, or other tests in this fixture.
        const draftDir = join(cwd, 'draft');
        mkdirSync(draftDir);
        writeFileSync(join(draftDir, 'issue.md'), '## Acceptance criteria\n- [ ] {#retain-token} Retains the token\n');
        const installedCli = join(cwd, 'node_modules', 'okproof', installed.bin.okproof);
        requireExit('draft native Node test', run(process.execPath, [
          installedCli, 'draft', '--issue', '2', '--issue-body', 'issue.md', '--runner', 'node',
        ], { cwd: draftDir, env }));
        const output = requireExit('native discovery runs the intentionally red stub', run(
          process.execPath, ['--test', '--test-reporter=tap'], { cwd: draftDir, env },
        ), 1);
        assert.match(output, /^not ok 1 - Retains the token \[okproof:2\.retain-token\]\r?$/m);
        assert.match(output, /not written yet: replace this stub with a test that proves the criterion/);
        assert.match(output, /^# tests 1\r?$/m);
        assert.ok(existsSync(join(draftDir, 'tests', 'okproof-2.test.mjs')));
        ok('installed CLI drafts a tagged red stub that Node discovers without a loader');
      }

      for (const partial of [false, true]) {
        const runnerEnv = partial ? { ...env, OKPROOF_SMOKE_PARTIAL: '1' } : env;
        const output = requireExit('run fixture tests', run(cmd, [...args, file], { cwd, env: runnerEnv }));
        writeFileSync(join(cwd, results), output);
        // These reporters do not supply assertion counts. This checks format and
        // packaging integration at E1, not assertion or CI provenance strength.
        const result = JSON.parse(requireExit('gate', consumerCli('gate', '--results', results, '--min-level', 'E1', '--json'), partial ? 1 : 0));
        assert.equal(result.ok, !partial);
        assert.deepEqual(result.dirs.flatMap((dir) => dir.ledgers.flatMap((ledger) => ledger.criteria.map(({ id, verdict }) => [id, verdict]))), [
          ['1.1', 'met'], ['1.2', partial ? 'untested' : 'met'],
        ], `${name}: gate reported the wrong criterion verdicts`);
        ok(`${name} installed ${installed.version}: ${partial ? 'uncovered criterion blocks the gate' : 'fully covered criteria pass'}`);
      }
    }
    console.log('Installed runner compatibility matrix passed.');
  }

  // 5. import() every export path from the extracted package.
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    try {
      const mod = await import(pathToFileURL(join(pkgDir, target.default)).href);
      if (Object.keys(mod).length === 0) fail(`import ${subpath} has no exports`);
      else ok(`import ${subpath} (${Object.keys(mod).length} exports)`);
    } catch (err) {
      fail(`import ${subpath}: ${err.message}`);
    }
  }
  // 6. Exercise named imports and public types through Node's package export
  // resolution, not absolute internal files. The fixture is also compiled and
  // executed against the previous published package when the contract is added.
  // Copy only the already extracted archive; no dependency install or network.
  const consumer = join(work, 'typed-consumer');
  mkdirSync(join(consumer, 'node_modules'), { recursive: true });
  cpSync(pkgDir, join(consumer, 'node_modules', 'okproof'), { recursive: true });
  copyFileSync(join(root, 'test', 'fixtures', 'pack-api', 'consumer.mts.txt'), join(consumer, 'consumer.mts'));
  const compile = run(process.execPath, [
    join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--ignoreConfig',
    '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'NodeNext',
    '--types', 'node', '--typeRoots', join(root, 'node_modules', '@types'), 'consumer.mts',
  ], { cwd: consumer, env });
  expect('packed consumer TypeScript entry points', compile, 0);
  if (compile.status === 0) expect('packed consumer named exports and behavior',
    run(process.execPath, ['consumer.mjs'], { cwd: consumer, env }), 0);
  // Keep only the exact archive that passed every smoke check. Never overwrite a
  // prior release candidate, and reject changes to the input during testing.
  if (retain && failures.length === 0) {
    const bytes = readFileSync(archive);
    if (digest(bytes) !== testedDigest) throw new Error('the tested tarball digest changed during smoke');
    writeFileSync(resolve(retain), bytes, { flag: 'wx' });
    ok(`retained tested tarball: ${retain}`);
  }
} catch (err) {
  fail(err.message);
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\n${failures.length} smoke check(s) failed.`);
  process.exit(1);
}
console.log('\nPack smoke test passed.');
