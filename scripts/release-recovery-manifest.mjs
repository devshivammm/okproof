// Canonical byte binding for retained release assets.
// No network, archive extraction, provider authentication, signature verification,
// attachment, publication, or tag movement. A manifest is not an authorization.
import { createHash } from 'node:crypto';

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const commitPattern = /^[0-9a-f]{40}$/;
const sha256Pattern = /^[0-9a-f]{64}$/;
const fields = ['repository', 'repositoryId', 'package', 'version', 'tag', 'commit',
  'workflow', 'runId', 'runAttempt', 'archiveSha256'];
const maxAssetBytes = 32 * 1024 * 1024;
const maxManifestBytes = 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const sri = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64');
const positiveInt = n => Number.isSafeInteger(n) && n > 0;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function reviewedIdentity(input) {
  if (!object(input) || Object.keys(input).length !== fields.length ||
      fields.some(field => !Object.hasOwn(input, field)) ||
      input.repository !== 'okproof/okproof' || input.repositoryId !== 1469730543 ||
      input.package !== 'okproof' || typeof input.version !== 'string' || input.version.length > 64 ||
      !stable.test(input.version) || input.tag !== 'v' + input.version ||
      typeof input.commit !== 'string' || !commitPattern.test(input.commit) ||
      input.workflow !== '.github/workflows/release.yml' ||
      !positiveInt(input.runId) || !positiveInt(input.runAttempt) ||
      typeof input.archiveSha256 !== 'string' || !sha256Pattern.test(input.archiveSha256)) {
    throw new Error('invalid or incomplete reviewed release identity');
  }
  return Object.fromEntries(fields.map(field => [field, input[field]]));
}

function assetNames(version) {
  return ['tgz', 'spdx.json', 'intoto.jsonl'].map(extension => 'okproof-' + version + '.' + extension);
}

function retainedFiles(identity, assets) {
  const names = assetNames(identity.version);
  if (!object(assets) || Object.keys(assets).length !== names.length ||
      names.some(name => !Object.hasOwn(assets, name) || !Buffer.isBuffer(assets[name]) ||
        assets[name].length === 0 || assets[name].length > maxAssetBytes)) {
    throw new Error('expected exactly three nonempty bounded retained asset files');
  }
  const files = names.map(name => ({ name, size: assets[name].length, sha256: sha256(assets[name]) }));
  if (files[0].sha256 !== identity.archiveSha256) {
    throw new Error('retained archive differs from independently expected archive digest');
  }
  return files;
}

// Producer only: pass the already verified pack digest and actual retained bytes.
export function makeManifest(input, assets) {
  const identity = reviewedIdentity(input);
  return Buffer.from(JSON.stringify({
    schemaVersion: 1, identity, artifactName: 'release-assets-' + identity.runAttempt,
    files: retainedFiles(identity, assets),
  }, null, 2) + '\n');
}

// Recovery never synthesizes a missing manifest from historical assets.
export function verifyManifest(input, assets, manifest) {
  if (!Buffer.isBuffer(manifest) || manifest.length === 0 || manifest.length > maxManifestBytes) {
    throw new Error('missing or invalid retained release manifest');
  }
  const expected = makeManifest(input, assets);
  if (!manifest.equals(expected)) throw new Error('retained release manifest mismatch');
  return JSON.parse(expected.toString('utf8'));
}

// Local consistency only: all inputs are externally supplied, not provider-authenticated.
// The existingTargets inventory must be explicitly supplied from a complete release
// asset lookup by the caller; each listed target must include the actual downloaded bytes.
export function localPreflight(input, assets, manifest, registry, registryArchive, existingTargets) {
  const verified = verifyManifest(input, assets, manifest);
  const names = verified.files.map(file => file.name);
  const archive = assets[names[0]];
  if (!object(registry) || registry.name !== verified.identity.package ||
      registry.version !== verified.identity.version || registry.deprecated ||
      registry.dist?.tarball !== 'https://registry.npmjs.org/okproof/-/' + names[0] ||
      registry.dist?.integrity !== sri(archive) || !Buffer.isBuffer(registryArchive) ||
      !registryArchive.equals(archive)) {
    throw new Error('registry metadata or archive bytes mismatch');
  }
  if (!Array.isArray(existingTargets)) throw new Error('missing existing release target inventory');
  const found = new Set();
  for (const item of existingTargets) {
    if (!object(item) || !names.includes(item.name) || found.has(item.name) || !Buffer.isBuffer(item.bytes)) {
      throw new Error('invalid or duplicate existing release target inventory');
    }
    if (!item.bytes.equals(assets[item.name])) throw new Error('existing release asset mismatch');
    found.add(item.name);
  }
  return {
    consistent: true,
    missing: names.filter(name => !found.has(name)),
    identical: names.filter(name => found.has(name)),
    providerVerified: false, signatureVerified: false, attachmentAuthorized: false,
    majorAlias: 'unchanged',
  };
}
