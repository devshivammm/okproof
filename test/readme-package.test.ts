import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const readme = readFileSync('README.md', 'utf8');
// Fenced command and configuration snippets are examples, not document links.
const prose = readme.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '');
const destinations = [
  ...Array.from(prose.matchAll(/\]\(([^\s)]+)\)/g), (match) => match[1]!),
  ...Array.from(prose.matchAll(/\b(?:href|src|srcset)="([^"]+)"/g), (match) => match[1]!),
];

test('package README media and document links survive outside the repository checkout', () => {
  // npm packs README but not the docs/ or examples/ trees. A renderer must not
  // depend on a relative-path rewrite, whether it renders npm or an extracted archive.
  assert.ok(destinations.length >= 20, 'expected the README navigation and media');
  for (const destination of destinations) {
    if (destination.startsWith('#')) continue;
    assert.ok(destination.startsWith('https://'), `not portable: ${destination}`);
    const url = new URL(destination);
    let source: string | undefined;
    if (url.hostname === 'raw.githubusercontent.com') {
      source = url.pathname.match(/^\/okproof\/okproof\/(?:v\d+\.\d+\.\d+|[0-9a-f]{40})\/(.+)$/)?.[1];
      assert.ok(source, `media must use a pinned project source: ${destination}`);
    } else if (url.hostname === 'github.com' && url.pathname.startsWith('/okproof/okproof/blob/')) {
      source = url.pathname.match(/^\/okproof\/okproof\/blob\/(?:v\d+\.\d+\.\d+|[0-9a-f]{40})\/(.+)$/)?.[1];
      assert.ok(source, "document must use a pinned project source: " + destination);
    }
    if (source) assert.ok(existsSync(source), `missing project path for ${destination}`);
  }
  assert.doesNotMatch(prose, /<script\b|<style\b|<iframe\b|\bonclick=/i);
});

test('README installation and navigation prioritize the published package, not the candidate', () => {
  const published = readFileSync('site/published-version.txt', 'utf8').trim();
  const install = readme.match(/^npm i -D okproof@(\d+\.\d+\.\d+)$/m)?.[1];
  const mcp = readme.match(/"args": \["-y", "okproof@(\d+\.\d+\.\d+)", "mcp"\]/)?.[1];
  assert.equal(install, published);
  assert.equal(mcp, published);
  assert.ok(readme.includes(`[Stable release ${published}]`));
  // Version-tagged project links advance together only after a verified publish.
  const stableRefs = destinations.flatMap(destination => {
    const match = destination.match(/^https:\/\/(?:raw\.githubusercontent\.com\/okproof\/okproof\/|github\.com\/okproof\/okproof\/(?:blob|tree|releases\/tag)\/)v(\d+\.\d+\.\d+)(?:\/|$)/);
    return match ? [match[1]!] : [];
  });
  assert.ok(stableRefs.length > 0, 'README should contain version-pinned links');
  assert.ok(stableRefs.every(ref => ref === published), 'reviewed stable README links must match the published marker');
  assert.ok(readme.indexOf('## Quick start') < readme.indexOf('## Enterprise rollout'));
});
