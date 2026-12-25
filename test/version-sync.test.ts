import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const version = JSON.parse(readFileSync('package.json', 'utf8')).version as string;

test('the launcher packages carry the package.json version', () => {
  assert.match(readFileSync('packaging/pypi/pyproject.toml', 'utf8'), new RegExp(`^version = "${version}"$`, 'm'));
  assert.match(readFileSync('packaging/crates/Cargo.toml', 'utf8'), new RegExp(`^version = "${version}"$`, 'm'));
  assert.equal(JSON.parse(readFileSync('server.json', 'utf8')).version, version);
});

function documentedActionPinVersions(text: string): string[] {
  // Immutable SHA examples or placeholders (which can contain spaces), not the moving v0 tag.
  const pins = text.split(/\r?\n/).filter((line) => /^[ \t]*(?:-[ \t]+)?uses:[ \t]+okproof\/okproof@(?:<|[0-9a-f]{40}(?:[ \t]|$))/.test(line));
  assert.ok(pins.length > 0, 'expected at least one documented Action pin example');
  return pins.map((line) => {
    const label = /[ \t]+# v(\d+\.\d+\.\d+)[ \t]*$/.exec(line);
    assert.ok(label, 'annotate the Action pin example with its published version');
    return label[1]!;
  });
}

test('the example Action pins in the docs name the current release', () => {
  const file = 'docs/github-action.md';
  const published = readFileSync('site/published-version.txt', 'utf8').trim();
  assert.match(published, /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/);
  for (const label of documentedActionPinVersions(readFileSync(file, 'utf8'))) {
    assert.equal(label, published, `${file} pins v${label}; the reviewed published version is v${published}`);
  }
});

test('Action documentation pin check handles placeholders and immutable examples without a vacuous pass', () => {
  const examples = [
    '  - uses: okproof/okproof@v0',
    '  - uses: okproof/okproof@<full commit sha> # v0.5.0',
    '  - uses: okproof/okproof@' + 'a'.repeat(40) + ' # v0.5.1',
    '  - name: Prove the criteria',
    '    uses: okproof/okproof@' + 'b'.repeat(40) + ' # v0.5.2',
  ].join('\n');
  assert.deepEqual(documentedActionPinVersions(examples), ['0.5.0', '0.5.1', '0.5.2']);
  assert.throws(() => documentedActionPinVersions('  - uses: okproof/okproof@v0'), /at least one/);
  assert.throws(() => documentedActionPinVersions('  - uses: okproof/okproof@<full commit sha>'), /annotate/);
});

test('the privileged split-trust example uses a published release at a full Action SHA', () => {
  const yaml = readFileSync('docs/workflows/split-trust.yml', 'utf8');
  const gate = yaml.split(/^---$/m).at(-1)!;
  assert.match(gate, /^  workflow_run:$/m);
  const refs = Array.from(gate.matchAll(/^\s+(?:- )?uses: okproof\/okproof@([^\s]+)(?: # v([^\s]+))?$/gm));
  assert.equal(refs.length, 1, 'the privileged workflow should call one external okproof action');
  assert.match(refs[0]![1]!, /^[0-9a-f]{40}$/, 'the executable Action reference must be immutable');
  // The pin is refreshed after publication; a release-prep version bump need not predict its own commit SHA.
  assert.match(refs[0]![2] ?? '', /^\d+\.\d+\.\d+$/, 'annotate the published version for maintainers');
});
