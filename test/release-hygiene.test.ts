import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const version: string = JSON.parse(readFileSync('package.json', 'utf8')).version;
const read = (p: string) => readFileSync(p, 'utf8');
const versionPattern = version.split('.').join('[.]');

test('launchers, citation and changelog carry the package.json version', () => {
  assert.match(read('CITATION.cff'), new RegExp(`^version: ${versionPattern}$`, 'm'));
  assert.match(read('packaging/crates/Cargo.toml'), new RegExp(`^version = "${versionPattern}"$`, 'm'));
  assert.match(read('packaging/pypi/pyproject.toml'), new RegExp(`^version = "${versionPattern}"$`, 'm'));
  assert.match(read('packaging/pypi/okproof/__init__.py'), new RegExp(`__version__ = "${versionPattern}"`));
  assert.match(read('packaging/docker/Dockerfile'), new RegExp(`ARG OKPROOF_VERSION=${versionPattern}`));
  const top = /^## \[(\d+\.\d+\.\d+)\]/m.exec(read('CHANGELOG.md'));
  assert.equal(top?.[1], version, 'the newest released section of CHANGELOG.md is the package version');
});

test('CITATION.cff date-released equals the date of the newest changelog release', () => {
  const m = /^## \[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})/m.exec(read('CHANGELOG.md'));
  assert.ok(m);
  assert.match(read('CITATION.cff'), new RegExp(`^date-released: ${m[2]}$`, 'm'));
});

test('the published tarball stays small and holds no tests, fixtures or sources of tests', () => {
  const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8', shell: process.platform === 'win32' });
  assert.equal(r.status, 0, r.stderr);
  const info = JSON.parse(r.stdout)[0] as { size: number; unpackedSize: number; files: { path: string }[] };
  const bad = info.files.map((f) => f.path).filter((p) => /^(dist\/test|test|examples|docs|\.github|scripts|editors|packaging|site)\//.test(p) || /\.map$/.test(p));
  assert.deepEqual(bad, []);
  assert.ok(info.size < 600 * 1024, `packed size ${info.size} bytes should stay under 600 KB`);
  assert.ok(info.unpackedSize < 2 * 1024 * 1024, `unpacked size ${info.unpackedSize} bytes should stay under 2 MB`);
});

test('official release accepts only canonical stable SemVer tag names', () => {
  const workflow = read('.github/workflows/release.yml');
  const guard = workflow.split('- name: Release is a vX.Y.Z tag on main')[1]!.split('- name: Tag matches package version')[0]!;
  const expression = /grep -Eq '([^']+)'/.exec(guard)?.[1];
  assert.ok(expression, 'release tag must be validated before fetching or building');
  const tag = new RegExp(expression);
  for (const valid of ['v0.6.0', 'v0.6.1', 'v0.6.2', 'v0.7.0', 'v1.0.0', 'v12.34.56']) {
    assert.ok(tag.test(valid), valid);
  }
  for (const invalid of ['0.6.1', 'v0', 'v0.6', 'v0.6.0-rc.1', 'v0.6.0+build', 'v00.6.0', 'v0.06.0', 'v0.6.01']) {
    assert.equal(tag.test(invalid), false, invalid);
  }
  const match = workflow.split('- name: Tag matches package version')[1]!.split('- run: npm ci')[0]!;
  assert.match(match, /tag="\$\{GITHUB_REF_NAME#v\}"/);
  assert.match(match, /require\('\.\/package\.json'\)\.version/);
  assert.match(match, /if \[ "\$tag" != "\$version" \]; then/);
  assert.match(match, /exit 1/);
});

test('release environment admits only a published event with boolean false prerelease flag', () => {
  const workflow = read('.github/workflows/release.yml');
  const publish = workflow.split('  publish:')[1]!.split('  release-assets:')[0]!;
  const jobGuard = publish.split('environment: npm')[0]!;
  assert.match(jobGuard, /if:.*github\.event_name == 'release'.*github\.event\.action == 'published'.*toJSON\(github\.event\.release\.prerelease\) == 'false'/);
  const eventGuard = publish.split('- name: Confirm stable release event')[1]!.split('- uses:')[0]!;
  const code = /node -e '([^']+)'/.exec(eventGuard)?.[1];
  assert.ok(code, 'read and validate actual event JSON before checkout or assembly');
  const temp = mkdtempSync(join(tmpdir(), 'okproof-stable-event-'));
  try {
    const eventPath = join(temp, 'event.json');
    const cases: Array<[string, string, boolean]> = [
      ['stable', JSON.stringify({ action: 'published', release: { prerelease: false } }), true],
      ['prerelease', JSON.stringify({ action: 'published', release: { prerelease: true } }), false],
      ['missing flag', JSON.stringify({ action: 'published', release: {} }), false],
      ['null flag', JSON.stringify({ action: 'published', release: { prerelease: null } }), false],
      ['coercible string', JSON.stringify({ action: 'published', release: { prerelease: 'false' } }), false],
      ['coercible number', JSON.stringify({ action: 'published', release: { prerelease: 0 } }), false],
      ['object', JSON.stringify({ action: 'published', release: { prerelease: {} } }), false],
      ['missing release', JSON.stringify({ action: 'published' }), false],
      ['wrong action', JSON.stringify({ action: 'edited', release: { prerelease: false } }), false],
      ['invalid JSON', '{', false],
    ];
    for (const [label, payload, allowed] of cases) {
      writeFileSync(eventPath, payload);
      const r: { status: number | null; stderr: string } = spawnSync(process.execPath, ['-e', code], {
        encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_PATH: eventPath },
      });
      assert.equal(r.status === 0, allowed, label + ': ' + r.stderr);
    }
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
