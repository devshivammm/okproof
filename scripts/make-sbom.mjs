// Writes a software bill of materials (SPDX 2.3 JSON) for the published package.
//
//   node scripts/make-sbom.mjs [--out <file>] [--check] [--tarball <file> --sha256 <digest>]
//
// Uses `npm sbom` (built into npm 9.5 and later), so it adds no dependency. okproof has no runtime
// dependencies, so the SBOM of what users install lists one package; development dependencies are
// left out (--omit dev) because they are not shipped. The release workflow runs this after the
// tarball is packed and attaches the file to the release. --check validates the output and exits 1
// when it is not a plausible SPDX document, or when it lists a package other than okproof (which
// would mean a runtime dependency was added: see docs/sbom-and-licences.md).
// Release artifact mode also checks the exact archive digest and manifest, then records
// that digest in the SPDX package, so the SBOM names the tested archive.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

const args = process.argv.slice(2);
const k = args.indexOf('--out');
const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
const out = resolve(k >= 0 && args[k + 1] ? args[k + 1] : `okproof-${pkg.version}.spdx.json`);
const artifactAt = args.indexOf('--tarball');
const shaAt = args.indexOf('--sha256');
const artifact = artifactAt >= 0 ? args[artifactAt + 1] : undefined;
const sha = shaAt >= 0 ? args[shaAt + 1] : undefined;
if (artifactAt >= 0 || shaAt >= 0) {
  if (!artifact || artifact.startsWith('-') || !sha || !/^[0-9a-f]{64}$/.test(sha)) {
    console.error('--tarball and --sha256 require an archive path and a lowercase SHA-256 digest');
    process.exit(2);
  }
  try {
    const actual = createHash('sha256').update(readFileSync(artifact)).digest('hex');
    if (actual !== sha) throw new Error('tarball SHA256 digest does not match the tested archive');
    // A relative archive name avoids interpreting a Windows drive letter as a remote host.
    const manifest = spawnSync('tar', ['-xOzf', basename(artifact), 'package/package.json'], { cwd: dirname(resolve(artifact)), encoding: 'utf8' });
    if (manifest.status !== 0) throw new Error('could not read the tarball package manifest');
    if (!isDeepStrictEqual(JSON.parse(manifest.stdout), pkg)) {
      throw new Error('tarball package manifest differs from the source used for the SBOM');
    }
    if (Object.keys(pkg.dependencies ?? {}).length > 0) throw new Error('tarball has runtime dependencies');
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

const r = spawnSync('npm', ['sbom', '--sbom-format', 'spdx', '--omit', 'dev', '--package-lock-only'], {
  encoding: 'utf8',
  shell: process.platform === 'win32',
  maxBuffer: 32 * 1024 * 1024,
});
if (r.status !== 0) {
  console.error(`npm sbom failed (status ${r.status}). It needs npm 9.5 or later.\n${r.stderr || ''}`);
  process.exit(1);
}
let doc;
try {
  doc = JSON.parse(r.stdout);
} catch {
  console.error('npm sbom did not write JSON.');
  process.exit(1);
}
if (typeof doc.spdxVersion !== 'string' || !doc.spdxVersion.startsWith('SPDX-') || !Array.isArray(doc.packages) || doc.packages.length === 0) {
  console.error('The output is not an SPDX document with packages.');
  process.exit(1);
}
if (args.includes('--check')) {
  const extra = doc.packages.filter((p) => p.name !== pkg.name);
  if (extra.length > 0) {
    console.error(`The SBOM lists packages besides ${pkg.name}: ${extra.map((p) => p.name).join(', ')}. okproof has no runtime dependencies; see docs/sbom-and-licences.md.`);
    process.exit(1);
  }
}
if (artifact) {
  const roots = doc.packages.filter((p) => p.name === pkg.name && p.versionInfo === pkg.version);
  if (roots.length !== 1 || doc.packages.length !== 1) {
    console.error('SBOM must identify exactly the tested package version');
    process.exit(1);
  }
  const entry = roots[0];
  entry.packageFileName = basename(artifact);
  entry.checksums = [...(entry.checksums ?? []).filter((c) => c.algorithm !== 'SHA256'), { algorithm: 'SHA256', checksumValue: sha }];
}
writeFileSync(out, JSON.stringify(doc, null, 2) + '\n');
console.log(`Wrote ${out} (${doc.spdxVersion}, ${doc.packages.length} package${doc.packages.length === 1 ? '' : 's'}).`);
