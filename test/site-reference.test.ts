import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

const root = process.cwd();
const script = join(root, 'scripts', 'build-site.mjs');

function workspace(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'okproof-reference-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function build(source: string, out: string): void {
  execFileSync(process.execPath, [script, '--root', source, '--out', out]);
}

function ids(html: string): string[] {
  return [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]!);
}

test('reference: previous README links and the definition-of-done disclosure work on Pages', (t) => {
  const out = workspace(t);
  build(root, out);
  const reference = readFileSync(join(out, 'reference.html'), 'utf8');
  const source = readFileSync(join(root, 'README.md'), 'utf8');
  const aliases = [...source.matchAll(/^<a name="([a-z0-9-]+)"><\/a>$/gm)].map((match) => match[1]!);
  assert.ok(aliases.includes('quick-start-30-seconds') && aliases.includes('okproof-definition-of-done'));
  const targets = ids(reference);
  for (const fragment of ['quick-start', 'a-smaller-first-example', ...aliases]) {
    const url = new URL(`reference.html#${fragment}`, 'https://okproof.github.io/okproof/');
    assert.equal(url.pathname, '/okproof/reference.html');
    assert.equal(targets.filter((id) => id === url.hash.slice(1)).length, 1, fragment);
  }
  assert.match(reference, /<details>\s*<summary>Definition of done: copy into AGENTS\.md or CLAUDE\.md<\/summary>\s*<pre><code class="language-markdown">&lt;!-- okproof --&gt;[\s\S]*?<\/code><\/pre>\s*<\/details>/);
  assert.doesNotMatch(reference, /&lt;details&gt;|&lt;a name=/);
});

test('reference: compatibility markup is narrow and cannot shadow existing fragment targets', (t) => {
  const dir = workspace(t);
  const out = join(dir, 'out');
  mkdirSync(join(dir, 'site'));
  writeFileSync(join(dir, 'site', 'published-version.txt'), '1.0.0\n');
  mkdirSync(join(dir, 'docs'));
  writeFileSync(join(dir, 'site', 'index.html'), '<!doctype html><title>Fixture</title>');
  writeFileSync(join(dir, 'package.json'), '{"version":"1.0.0"}');
  const legacy = [
    '<a name="legacy"></a>',
    '<a name="legacy"></a>',
    '<a name="current"></a>',
    '<a name="main"></a>',
    '## Current',
    '',
    '<details>',
    '<summary>Show & read</summary>',
    '',
    '```markdown',
    '<a name="inside-code"></a>',
    '<em>escaped inside the fence</em>',
    '```',
    '</details>',
    '',
    '<a name="bad&name"></a>',
    '<details open>',
    '<summary><em>Raw summary markup stays escaped</em></summary>',
    '</details>',
  ].join('\n');
  writeFileSync(join(dir, 'README.md'), '# Fixture\n\n' + legacy);
  writeFileSync(join(dir, 'docs', 'other.md'), '# Other\n\n' + legacy);
  build(dir, out);
  const reference = readFileSync(join(out, 'reference.html'), 'utf8');
  for (const id of ['main', 'current', 'legacy']) assert.equal(ids(reference).filter((v) => v === id).length, 1, id);
  assert.ok(!ids(reference).includes('inside-code'));
  assert.match(reference, /<details>\s*<summary>Show &amp; read<\/summary>/);
  assert.match(reference, /&lt;em&gt;escaped inside the fence&lt;\/em&gt;/);
  assert.match(reference, /&lt;a name=&quot;bad&amp;name&quot;&gt;/);
  assert.match(reference, /&lt;details open&gt;/);
  assert.doesNotMatch(reference, /<details open>|<em>Raw summary markup stays escaped<\/em>/);
  const other = readFileSync(join(out, 'other.html'), 'utf8');
  assert.ok(!ids(other).includes('legacy'));
  assert.match(other, /&lt;details&gt;/);
  assert.doesNotMatch(other, /<details>/);
});
