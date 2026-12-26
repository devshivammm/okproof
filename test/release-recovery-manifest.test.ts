import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const load = () => import(pathToFileURL(join(process.cwd(), 'scripts/release-recovery-manifest.mjs')).href);
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const sri = (b: Buffer) => 'sha512-' + createHash('sha512').update(b).digest('base64');

const version = '9.8.7';
const names = ['okproof-9.8.7.tgz', 'okproof-9.8.7.spdx.json', 'okproof-9.8.7.intoto.jsonl'];
const assets: Record<string, Buffer> = Object.fromEntries(names.map((name, i) => [name, Buffer.from('neutral synthetic asset ' + i)]));
const identity = {
  repository: 'okproof/okproof', repositoryId: 1469730543, package: 'okproof', version,
  tag: 'v' + version, commit: 'a'.repeat(40), workflow: '.github/workflows/release.yml',
  runId: 1001, runAttempt: 2, archiveSha256: sha256(assets[names[0]!]!),
};
const registry = { name: 'okproof', version, dist: {
  tarball: 'https://registry.npmjs.org/okproof/-/okproof-9.8.7.tgz',
  integrity: sri(assets[names[0]!]!),
} };
const existing = (name: string) => ({ name, bytes: assets[name]! });

test('manifest deterministically binds exact producer identity and three retained file digests', async () => {
  const { makeManifest, verifyManifest } = await load();
  const bytes = makeManifest(identity, assets);
  const plain = JSON.parse(bytes.toString('utf8'));
  assert.equal(plain.schemaVersion, 1);
  assert.deepEqual(plain.identity, identity);
  assert.equal(plain.artifactName, 'release-assets-2');
  assert.deepEqual(plain.files, names.map(name => ({ name, size: assets[name]!.length, sha256: sha256(assets[name]!) })));
  assert.deepEqual(makeManifest(identity, Object.fromEntries(Object.entries(assets).reverse())), bytes);
  assert.deepEqual(verifyManifest(identity, assets, bytes), plain);
  assert.throws(() => verifyManifest(identity, assets, Buffer.from(bytes.toString().trim())), /manifest/i);
  assert.throws(() => verifyManifest(identity, assets, Buffer.from(bytes.toString().replace('"schemaVersion": 1', '"schemaVersion": 1, "extra": 1'))), /manifest/i);
});

test('manifest generation rejects wrong source identity and mismatched trusted archive digest', async () => {
  const { makeManifest, verifyManifest } = await load();
  const bytes = makeManifest(identity, assets);
  for (const invalid of [
    { repository: 'other/okproof' }, { repositoryId: 1 }, { package: 'other' },
    { version: '09.8.7' }, { version: '9.8.7-rc.1' }, { tag: 'v9.8.8' },
    { commit: 'a'.repeat(39) }, { commit: 'A'.repeat(40) }, { workflow: '.github/workflows/other.yml' },
    { runId: 0 }, { runId: 1.5 }, { runAttempt: 0 }, { runAttempt: Number.MAX_SAFE_INTEGER + 1 },
    { archiveSha256: 'b'.repeat(64) }, { unknown: true },
  ]) assert.throws(() => makeManifest({ ...identity, ...invalid }, assets), /identity|archive/i);
  for (const changed of [{ commit: 'b'.repeat(40) }, { runId: 1002 }, { runAttempt: 3 }]) {
    assert.throws(() => verifyManifest({ ...identity, ...changed }, assets, bytes), /manifest/i);
  }
});

test('missing historic manifest, changed or unexpected retained bytes fail closed', async () => {
  const { makeManifest, verifyManifest } = await load();
  const bytes = makeManifest(identity, assets);
  assert.throws(() => verifyManifest(identity, assets, undefined), /manifest/i);
  assert.throws(() => makeManifest(identity, { ...assets, extra: Buffer.from('x') }), /asset/i);
  const fewer = { ...assets };
  delete fewer[names[1]!];
  assert.throws(() => makeManifest(identity, fewer), /asset/i);
  for (const name of names) {
    assert.throws(() => verifyManifest(identity, { ...assets, [name]: Buffer.from('changed') }, bytes), /manifest|archive/i);
    assert.throws(() => makeManifest(identity, { ...assets, [name]: Buffer.alloc(0) }), /asset/i);
  }
});

test('offline preflight checks exact registry bytes and plans only missing target assets, never authorization', async () => {
  const { makeManifest, localPreflight } = await load();
  const manifest = makeManifest(identity, assets);
  const prior = localPreflight(identity, assets, manifest, registry, assets[names[0]!]!, []);
  assert.deepEqual(prior.missing, names);
  assert.deepEqual(prior.identical, []);
  assert.equal(prior.providerVerified, false);
  assert.equal(prior.signatureVerified, false);
  assert.equal(prior.attachmentAuthorized, false);
  assert.equal(prior.majorAlias, 'unchanged');
  assert.deepEqual(localPreflight(identity, assets, manifest, registry, assets[names[0]!]!, []), prior);
  const part = localPreflight(identity, assets, manifest, registry, assets[names[0]!]!, [existing(names[1]!)]);
  assert.deepEqual(part.identical, [names[1]]);
  assert.deepEqual(part.missing, [names[0], names[2]]);
  const all = localPreflight(identity, assets, manifest, registry, assets[names[0]!]!, names.map(existing));
  assert.deepEqual(all.identical, names);
  assert.deepEqual(all.missing, []);
  assert.equal(all.attachmentAuthorized, false);
  for (const bad of [
    { ...registry, name: 'other' }, { ...registry, version: '9.8.6' }, { ...registry, deprecated: 'obsolete' },
    { ...registry, dist: { ...registry.dist, tarball: 'https://example.invalid/package.tgz' }},
    { ...registry, dist: { ...registry.dist, integrity: sri(Buffer.from('different')) }},
  ]) assert.throws(() => localPreflight(identity, assets, manifest, bad, assets[names[0]!]!, []), /registry/i);
  assert.throws(() => localPreflight(identity, assets, manifest, registry, Buffer.from('different'), []), /registry/i);
  assert.throws(() => localPreflight(identity, assets, manifest, registry, assets[names[0]!]!, undefined), /inventory/i);
  assert.throws(() => localPreflight(identity, assets, manifest, registry, assets[names[0]!]!, [existing(names[0]!), existing(names[0]!)]), /inventory/i);
  assert.throws(() => localPreflight(identity, assets, manifest, registry, assets[names[0]!]!, [{ name: names[1], bytes: Buffer.from('different') }]), /mismatch/i);
  assert.throws(() => localPreflight(identity, assets, manifest, registry, assets[names[0]!]!, [{ name: 'other', bytes: Buffer.from('x') }]), /inventory/i);
});
