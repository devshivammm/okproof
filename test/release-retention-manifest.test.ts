import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, symlinkSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
const version = JSON.parse(readFileSync('package.json', 'utf8')).version as string;
const names = ['tgz', 'spdx.json', 'intoto.jsonl'].map(ext => 'okproof-' + version + '.' + ext);
const manifestName = 'release-manifest.json';
const sha = 'a'.repeat(40);

test('release retains manifest before publication and verifies exact producer attempt before the same three public attachments', () => {
  const publish = workflow.split('  release-assets:')[0]!;
  const downstream = workflow.split('  release-assets:')[1]!.split('  move-major-tag:')[0]!;
  const collect = publish.indexOf('cp "$TARBALL" release-assets/');
  const manifest = publish.indexOf('node scripts/retain-release-manifest.mjs create release-assets');
  const upload = publish.indexOf('actions/upload-artifact@');
  const npm = publish.indexOf('npm publish "$TARBALL"');
  assert.ok(collect > 0 && collect < manifest && manifest < upload && upload < npm);
  assert.match(publish, /producer_attempt: \$\{\{ steps\.package\.outputs\.producer_attempt \}\}/);
  assert.match(publish, /producer_attempt=%s/);
  assert.match(publish, /PRODUCER_ATTEMPT: \$\{\{ steps\.package\.outputs\.producer_attempt \}\}/);
  assert.match(publish, /ASSETS_NAME: \$\{\{ steps\.package\.outputs\.assets_name \}\}/);
  assert.match(downstream, /needs: publish/);
  assert.match(downstream, /permissions:\n      contents: write\n/);
  assert.match(downstream, /actions\/checkout@[a-f0-9]{40}[^\n]*\n        with:\n          ref: \$\{\{ github\.sha \}\}\n          persist-credentials: false/);
  assert.match(downstream, /actions\/setup-node@[a-f0-9]{40}/);
  assert.match(downstream, /PRODUCER_ATTEMPT: \$\{\{ needs\.publish\.outputs\.producer_attempt \}\}/);
  assert.match(downstream, /ASSETS_NAME: \$\{\{ needs\.publish\.outputs\.assets_name \}\}/);
  assert.match(downstream, /git rev-parse --verify HEAD/);
  const verify = downstream.indexOf('node scripts/retain-release-manifest.mjs verify release-assets');
  assert.ok(downstream.indexOf('actions/download-artifact@') < verify && verify < downstream.indexOf('gh release upload'));
  assert.doesNotMatch(downstream.slice(0, verify), /GH_TOKEN|id-token:|attestations:|npm publish/);
  assert.doesNotMatch(downstream, /GITHUB_RUN_ATTEMPT|github\.run_attempt/);
  assert.match(downstream, /files=\(release-assets\/okproof-\*\.tgz release-assets\/okproof-\*\.intoto\.jsonl release-assets\/okproof-\*\.spdx\.json\)/);
  assert.match(workflow, /move-major-tag:\n    needs: \[publish, release-assets\]/);
});

function fixture(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'okproof-retention-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of names) writeFileSync(join(dir, name), 'neutral synthetic ' + name);
  const env = {
    ...process.env,
    GITHUB_REPOSITORY: 'okproof/okproof', GITHUB_REPOSITORY_ID: '1469730543',
    GITHUB_SHA: sha, GITHUB_REF: 'refs/tags/v' + version,
    GITHUB_WORKFLOW_REF: 'okproof/okproof/.github/workflows/release.yml@refs/tags/v' + version,
    GITHUB_WORKFLOW_SHA: sha, GITHUB_EVENT_NAME: 'release', GITHUB_RUN_ID: '1001',
    GITHUB_RUN_ATTEMPT: '2', PRODUCER_ATTEMPT: '2', ASSETS_NAME: 'release-assets-2',
    DIGEST: createHash('sha256').update(readFileSync(join(dir, names[0]!))).digest('hex'),
  };
  const run = (mode: string, overrides: Record<string, string> = {}) =>
    spawnSync(process.execPath, ['scripts/retain-release-manifest.mjs', mode, dir], {
      env: { ...env, ...overrides }, encoding: 'utf8',
    });
  return { dir, run, env };
}

test('retention wrapper creates exactly one manifest and downstream reruns verify original producer bytes', t => {
  const { dir, run } = fixture(t);
  const legacy = run('verify');
  assert.equal(legacy.status, 1);
  assert.deepEqual(readdirSync(dir).sort(), [...names].sort(), 'legacy verification must not write');
  const created = run('create');
  assert.equal(created.status, 0, created.stderr);
  assert.deepEqual(readdirSync(dir).sort(), [...names, manifestName].sort());
  const manifest = readFileSync(join(dir, manifestName));
  assert.equal(JSON.parse(manifest.toString()).identity.runAttempt, 2);
  assert.equal(run('create').status, 1, 'producer may not overwrite a manifest');
  assert.deepEqual(readFileSync(join(dir, manifestName)), manifest);
  for (const mode of [{}, { GITHUB_RUN_ATTEMPT: '3' }]) {
    const verified = run('verify', mode as Record<string, string>);
    assert.equal(verified.status, 0, verified.stderr);
  }
  assert.equal(run('verify', { PRODUCER_ATTEMPT: '3', ASSETS_NAME: 'release-assets-3' }).status, 1);
  assert.deepEqual(readFileSync(join(dir, manifestName)), manifest);
});

test('retention wrapper fails closed for incorrect producer context, extra files and tampered manifest or assets', t => {
  const { dir, run } = fixture(t);
  const invalidContexts: Record<string, string>[] = [
    { GITHUB_REPOSITORY_ID: '01469730543' }, { GITHUB_REPOSITORY_ID: '1' }, { GITHUB_REPOSITORY: 'other/okproof' },
    { GITHUB_SHA: 'b'.repeat(40) }, { GITHUB_WORKFLOW_SHA: 'b'.repeat(40) },
    { GITHUB_WORKFLOW_REF: 'okproof/okproof/.github/workflows/other.yml@refs/tags/v' + version },
    { GITHUB_REF: 'refs/heads/main' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { GITHUB_RUN_ID: '0' }, { PRODUCER_ATTEMPT: '02' }, { ASSETS_NAME: 'release-assets-3' },
    { DIGEST: 'b'.repeat(64) },
  ];
  for (const bad of invalidContexts) assert.equal(run('create', bad).status, 1, JSON.stringify(bad));
  assert.equal(run('create').status, 0);
  const path = join(dir, manifestName);
  const bytes = readFileSync(path);
  writeFileSync(path, bytes.toString().replace('"schemaVersion": 1', '"schemaVersion": 1, "schemaVersion": 1'));
  assert.equal(run('verify').status, 1);
  writeFileSync(path, bytes);
  for (const name of names) {
    const file = join(dir, name);
    const old = readFileSync(file);
    writeFileSync(file, 'changed');
    assert.equal(run('verify').status, 1);
    writeFileSync(file, old);
  }
  writeFileSync(join(dir, 'extra.txt'), 'extra');
  assert.equal(run('verify').status, 1);
  rmSync(join(dir, 'extra.txt'));
  rmSync(path);
  assert.equal(run('verify').status, 1);
  assert.deepEqual(readdirSync(dir).sort(), [...names].sort());
});

test('retention wrapper rejects a directory instead of hashing a regular retained file', t => {
  const { dir, run } = fixture(t);
  const first = join(dir, names[0]!);
  rmSync(first);
  mkdirSync(first);
  const result = run('create');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /release retention manifest/i);
});

test('retention wrapper opens one bounded descriptor and rejects unsupported member types without blocking', t => {
  const { dir, env } = fixture(t);
  const first = join(dir, names[0]!);
  const original = readFileSync(first);
  const run = (extra: string[] = []) =>
    spawnSync(process.execPath, [...extra, 'scripts/retain-release-manifest.mjs', 'create', dir], {
      env, encoding: 'utf8', timeout: 5000,
    });
  // Guard against accidentally handing an open descriptor to an unbounded readFileSync.
  // This is a neutral synthetic probe in a separate process, not a race against release artifacts.
  const preload = join(dir, '..', 'okproof-bounded-read-' + basename(dir) + '.mjs');
  t.after(() => rmSync(preload, { force: true }));
  writeFileSync(preload, `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    const read = fs.readFileSync;
    fs.readFileSync = function (target, ...args) {
      if (typeof target === 'number') throw new Error('unbounded descriptor read');
      return read.call(this, target, ...args);
    };
    syncBuiltinESMExports();`);
  const valid = run(['--import', pathToFileURL(preload).href]);
  assert.equal(valid.status, 0, valid.stderr);
  rmSync(join(dir, manifestName));
  rmSync(first);
  if (process.platform !== 'win32') {
    symlinkSync(names[1]!, first);
    assert.equal(run().status, 1);
    rmSync(first);
  }
  writeFileSync(first, '');
  assert.equal(run().status, 1);
  writeFileSync(first, original);
  truncateSync(first, 32 * 1024 * 1024 + 1);
  assert.equal(run().status, 1);
  rmSync(first);
  if (process.platform !== 'win32') {
    const fifo = spawnSync('mkfifo', [first]);
    assert.equal(fifo.status, 0);
    assert.equal(run().status, 1, 'FIFO must not block the process');
  }
  assert.ok(!readdirSync(dir).includes(manifestName));
});
