import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// The documentation index may cite external HTTPS sources. We check these
// syntactically without network access; repository-local links must still resolve.
function assertIndexLink(link: string): void {
  if (link.startsWith('https://')) {
    const url = new URL(link);
    assert.equal(url.protocol, 'https:');
    assert.ok(url.hostname, 'external index link must have a host');
    assert.equal(url.username, '', 'external index link must not embed credentials');
    assert.equal(url.password, '', 'external index link must not embed credentials');
    return;
  }
  assert.ok(existsSync(join('docs', link)), `docs/README.md links ${link}, which does not exist`);
}

test('docs/README.md links every page in docs/, and every local link resolves', () => {
  const index = readFileSync('docs/README.md', 'utf8');
  const links = [...index.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)].map((m) => m[1]!);
  for (const l of links) assertIndexLink(l);
  const pages = readdirSync('docs').filter((f) => f.endsWith('.md') && f !== 'README.md');
  const missing = pages.filter((p) => !links.includes(p));
  assert.deepEqual(missing, [], 'add these pages to docs/README.md');
});

test('index link validation accepts a local document and an external HTTPS citation', () => {
  assert.doesNotThrow(() => assertIndexLink('proof-files-and-gate.md'));
  assert.doesNotThrow(() => assertIndexLink('https://github.com/okproof/okproof/graphs/traffic'));
});

test('index link validation still rejects missing local files and unsafe external destinations', () => {
  assert.throws(() => assertIndexLink('not-a-real-doc.md'), /does not exist/);
  assert.throws(() => assertIndexLink('https://'), /Invalid URL/);
  assert.throws(() => assertIndexLink('https://user:password@example.org/'), /must not embed credentials/);
  assert.throws(() => assertIndexLink('http://example.org/'), /does not exist/);
  assert.throws(() => assertIndexLink('javascript:alert(1)'), /does not exist/);
});
