import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('site: Documentation is a direct main navigation link to the existing documentation index', () => {
  const out = mkdtempSync(join(tmpdir(), 'okproof-doc-nav-'));
  const read = (file: string) => readFileSync(join(out, file), 'utf8');
  const project = 'https://okproof.github.io/okproof/';
  try {
    const build = spawnSync(process.execPath, ['scripts/build-site.mjs', '--out', out], { encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr);
    const home = read('index.html');
    const nav = home.match(/<nav aria-label="Main">([\s\S]*?)<\/nav>/)?.[1];
    assert.ok(nav, 'homepage has main navigation');
    const links = [...nav.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
    const hrefFor = (label: string) => {
      const matches = links.filter((link) => link[2] === label);
      assert.equal(matches.length, 1, 'one visible main navigation link named ' + label);
      return matches[0]![1]!;
    };
    const docsHref = hrefFor('Documentation');
    const referenceHref = hrefFor('Reference');
    assert.equal(docsHref, 'readme.html');
    assert.equal(new URL(docsHref, project).pathname, '/okproof/readme.html');
    assert.equal(new URL(referenceHref, project).pathname, '/okproof/reference.html');
    assert.notEqual(docsHref, referenceHref);
    const index = read(docsHref);
    assert.match(index, /<h1[^>]*>okproof documentation<\/h1>/);
    assert.match(index, /<a href="readme\.html" aria-current="page">Documentation<\/a>/);
    assert.ok(index.includes('<link rel="canonical" href="' + new URL(docsHref, project).href + '">'));
    assert.ok(home.includes('<link rel="canonical" href="' + project + '">'));
    assert.match(read('sitemap.xml'), /<loc>https:\/\/okproof\.github\.io\/okproof\/readme\.html<\/loc>/);
    for (const agentDoc of ['llms.txt', 'llms-full.txt']) {
      assert.ok(home.includes('href="' + agentDoc + '"'));
      assert.equal(read(agentDoc), readFileSync(agentDoc, 'utf8'));
    }
  } finally { rmSync(out, { recursive: true, force: true }); }
});
