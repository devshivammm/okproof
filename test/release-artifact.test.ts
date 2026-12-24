import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('release smoke retains one tested archive and SBOM binds the exact digest', () => {
  const temp = mkdtempSync(join(tmpdir(), 'okproof-release-artifact-'));
  try {
    const archive = join(temp, 'okproof.tgz');
    const smoke = spawnSync(process.execPath, ['scripts/pack-smoke.mjs', '--retain-tarball', archive], { encoding: 'utf8' });
    assert.equal(smoke.status, 0, smoke.stdout + smoke.stderr);
    const bytes = readFileSync(archive);
    const digest = createHash('sha256').update(bytes).digest('hex');
    const out = join(temp, 'artifact.spdx.json');
    const sbom = () => spawnSync(process.execPath, ['scripts/make-sbom.mjs', '--check', '--out', out, '--tarball', archive, '--sha256', digest], { encoding: 'utf8' });
    const good = sbom();
    assert.equal(good.status, 0, good.stdout + good.stderr);
    const doc = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual(doc.packages.map((p: { name: string }) => p.name), ['okproof']);
    assert.ok(doc.packages[0].checksums.some((c: { algorithm: string; checksumValue: string }) => c.algorithm === 'SHA256' && c.checksumValue === digest));
    writeFileSync(archive, Buffer.concat([bytes, Buffer.from('altered')]));
    const altered = sbom();
    assert.notEqual(altered.status, 0, 'modified archive must fail before SBOM generation');
    assert.match(altered.stderr, /digest|SHA256/i);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('release uses the same exact smoke archive and digest before SBOM, attestation, publish, and asset collection', () => {
  const yml = readFileSync('.github/workflows/release.yml', 'utf8').split('  move-major-tag:')[0]!;
  const smoke = yml.indexOf('node scripts/pack-smoke.mjs --runner-matrix --retain-tarball');
  assert.ok(smoke > 0, 'retain the archive from smoke instead of repacking');
  assert.doesNotMatch(yml, /run: npm pack\b/);
  const sbom = yml.indexOf('node scripts/make-sbom.mjs --check --tarball');
  const attest = yml.indexOf('actions/attest-build-provenance');
  const publish = yml.indexOf('npm publish "$TARBALL"');
  const collect = yml.indexOf('cp "$TARBALL" release-assets/');
  assert.ok(smoke < sbom && sbom < attest && attest < publish && publish < collect);
  assert.match(yml, /subject-path: \$\{\{ steps\.package\.outputs\.tarball \}\}/);
  assert.equal((yml.match(/sha256sum --check --strict/g) ?? []).length, 5, 'check retained digest before SBOM, attest, publish, collection and release upload');
});
