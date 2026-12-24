import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = join(process.cwd(), 'scripts', 'build-site.mjs');
test('site: published marker alone controls visible install and structured software version', () => {
  const root = mkdtempSync(join(tmpdir(), 'okproof-version-'));
  try {
    const site = join(root, 'site');
    const out = join(root, '_site');
    mkdirSync(site);
    writeFileSync(join(root, 'package.json'), '{"version":"9.9.9"}');
    writeFileSync(join(root, 'README.md'), '# Fixture\n');
    writeFileSync(join(site, 'index.html'), '<pre>npm i -D okproof@{{version}}</pre>\n<script type="application/ld+json">{"softwareVersion":"{{version}}"}</script>\n');
    const build = () => spawnSync(process.execPath, [script, '--root', root, '--out', out], { encoding: 'utf8' });
    const marker = join(site, 'published-version.txt');
    for (const version of ['0.5.0', '0.6.0']) {
      writeFileSync(marker, version + '\n');
      const result = build();
      assert.equal(result.status, 0, result.stderr);
      const home = readFileSync(join(out, 'index.html'), 'utf8');
      assert.ok(home.includes('npm i -D okproof@' + version), home);
      assert.ok(home.includes('"softwareVersion":"' + version + '"'), home);
      assert.ok(!existsSync(join(out, 'published-version.txt')));
    }
    const sentinel = join(out, 'index.html');
    const previous = readFileSync(sentinel, 'utf8');
    for (const invalid of [null, '', '00.6.0', '0.6.0-rc.1', '0.6.0+build', '0.6.0\n1.2.3', '<invalid>']) {
      if (invalid === null) rmSync(marker);
      else writeFileSync(marker, invalid);
      const result = build();
      assert.notEqual(result.status, 0, String(invalid));
      assert.match(result.stderr, /published-version\.txt/);
      assert.equal(readFileSync(sentinel, 'utf8'), previous);
    }
    rmSync(marker);
    mkdirSync(marker);
    const directoryMarker = build();
    assert.notEqual(directoryMarker.status, 0);
    assert.match(directoryMarker.stderr, /published-version\.txt must be a regular file/);
    assert.equal(readFileSync(sentinel, 'utf8'), previous);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
