import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { VERDICTS } from '../src/ledger.js';

const repo = process.cwd();
const script = join(repo, 'scripts', 'build-site.mjs');

function build(root: string, out: string) {
  const r = spawnSync(process.execPath, [script, '--root', root, '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

const tmp = () => mkdtempSync(join(tmpdir(), 'okproof-site-'));
const html = (dir: string) => readdirSync(dir).filter((f) => f.endsWith('.html'));
const read = (dir: string, f: string) => readFileSync(join(dir, f), 'utf8');

test('site: real docs build, and every page has title, description and canonical', () => {
  const out = tmp();
  build(repo, out);
  const pages = html(out);
  for (const p of ['index.html', '404.html', 'reference.html', 'why.html', 'trust.html', 'stable-ids.html', 'changelog.html']) {
    assert.ok(pages.includes(p), `missing ${p}`);
  }
  for (const p of pages) {
    const t = read(out, p);
    assert.match(t, /<title>[^<]{5,}<\/title>/, `${p} title`);
    assert.match(t, /<meta name="description" content="[^"]{20,}"/, `${p} description`);
    assert.match(t, /<link rel="canonical" href="https:\/\/okproof\.github\.io\/okproof\/[^"]*">/, `${p} canonical`);
    assert.deepEqual([...t.matchAll(/<meta name="robots" content="([^"]+)"/g)].map(m => m[1]),
      [p === '404.html' ? 'noindex' : 'index, follow'], `${p} robots directive`);
    // Inspect the exact emitted markup; the inactive placeholder is plain text,
    // not a meta element. Do not rewrite the HTML before checking it.
    assert.doesNotMatch(t, /<meta\b[^>]*\bname\s*=\s*["']?google-site-verification\b/i, `${p} verification must remain inactive`);
    if (p === 'index.html') assert.match(t, /<!-- Google Search Console verification: inactive until an approved token is supplied\. -->/);
  }
  assert.match(read(out, 'index.html'), /"@type": "SoftwareApplication"/);
  const canonical = /<link rel="canonical" href="([^"]*)">/.exec(read(out, 'index.html'));
  assert.ok(canonical, 'index.html has a canonical link');
  const canonicalUrl = new URL(canonical[1]!);
  assert.equal(canonicalUrl.protocol, 'https:');
  assert.equal(canonicalUrl.host, 'okproof.github.io');
  assert.equal(canonicalUrl.pathname, '/okproof/');
  assert.doesNotMatch(read(out, 'index.html'), /\{\{version\}\}/);
});

test('site: quick start initializes a fresh project before checking it and links to the proof walkthrough', () => {
  const out = tmp();
  build(repo, out);
  const home = read(out, 'index.html');
  const quickStart = home.match(/<h2 id="quick-start">[^<]+<\/h2>([\s\S]*?)<h2 /)?.[1];
  assert.ok(quickStart, 'home has a quick-start section');
  const commands = home.match(/<pre><code>([\s\S]*?)<\/code><\/pre>/)?.[1]?.split('\n') ?? [];
  const install = commands.findIndex((line) => line.startsWith('npm i -D okproof@'));
  const init = commands.findIndex((line) => line.startsWith('npx okproof init '));
  const check = commands.indexOf('npx okproof check');
  assert.ok(install >= 0 && install < init && init < check, 'the first command block must install, initialize, and then check');
  assert.match(quickStart, /href="reference\.html#quick-start"/);
});

test('site: the reference shows how to persist evidence before rendering the first proof report', () => {
  const out = tmp();
  build(repo, out);
  const reference = read(out, 'reference.html');
  const quickStart = reference.match(/<h2 id="quick-start">[^<]+<\/h2>([\s\S]*?)<h2 /)?.[1];
  assert.ok(quickStart, 'reference has a quick-start section');
  assert.match(quickStart, /<code>\{placeholder\}<\/code>/);
  const gate = quickStart.indexOf('npx okproof gate --results junit.xml');
  const ingest = quickStart.indexOf('npx okproof ingest junit.xml');
  const report = quickStart.indexOf('npx okproof report --out proof.html .okproof');
  assert.ok(gate >= 0 && gate < ingest && ingest < report, 'check results, write a ledger, then render the report');
});

test('site: publishes both agent documentation files and links to them from the homepage', () => {
  const out = tmp();
  build(repo, out);
  const hrefs = [...read(out, 'index.html').matchAll(/\shref="([^"]*)"/g)].map((m) => m[1]!);
  for (const name of ['llms.txt', 'llms-full.txt']) {
    assert.equal(read(out, name), read(repo, name), `${name} should be published verbatim`);
    const href = hrefs.find((link) => link === name);
    assert.ok(href, `Homepage should have a project-relative link to ${name}`);
    assert.equal(new URL(href, 'https://okproof.github.io/okproof/').pathname, `/okproof/${name}`);
  }
});

test('site: Pages rebuilds when an index, its generator, or the version changes', () => {
  const workflow = read(repo, '.github/workflows/pages.yml');
  for (const file of ['llms.txt', 'llms-full.txt', 'scripts/make-llms.mjs', 'package.json']) {
    assert.ok(workflow.includes(`- '${file}'`), `Pages should watch ${file}`);
  }
  // The site builder now consumes the enterprise README and named media. Keep
  // those triggers inside push.paths (not a comment or another job's input).
  const pushPaths = workflow.match(/^  push:\r?\n    branches: \[main\]\r?\n    paths:\r?\n((?:      - '[^'\r\n]+'\r?\n)+)/m)?.[1];
  assert.ok(pushPaths, 'Pages must watch paths for main pushes');
  const filters = [...pushPaths.matchAll(/^      - '([^']+)'$/gm)].map(m => m[1]);
  assert.ok(filters.includes('examples/enterprise-rollout/**'), 'README-only and other walkthrough source changes trigger Pages');
  assert.ok(filters.includes('docs/assets/enterprise-rollout-*'), 'poster-only or video-only changes trigger Pages');
  assert.ok(workflow.includes('node scripts/make-llms.mjs --check'), 'Pages should reject a stale full index');
});

test('site: sitemap lists every indexable page, robots.txt points to it', () => {
  const out = tmp();
  build(repo, out);
  const sitemap = read(out, 'sitemap.xml');
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]!));
  for (const u of locs) {
    assert.equal(u.protocol, 'https:');
    assert.equal(u.host, 'okproof.github.io');
  }
  const paths = new Set(locs.map((u) => u.pathname));
  for (const p of html(out).filter((f) => f !== '404.html')) {
    const expected = p === 'index.html' ? '/okproof/' : `/okproof/${p}`;
    assert.ok(paths.has(expected), `sitemap lacks ${expected}`);
  }
  assert.ok(![...paths].some((p) => p.split('/').pop() === '404.html'));
  assert.match(read(out, 'robots.txt'), /Sitemap: https:\/\/okproof\.github\.io\/okproof\/sitemap\.xml/);
});

test('site: internal links and anchors resolve', () => {
  const out = tmp();
  build(repo, out);
  const ids = new Map<string, Set<string>>();
  for (const p of html(out)) ids.set(p, new Set([...read(out, p).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
  for (const p of html(out)) {
    if (p === '404.html') continue; // uses absolute /okproof/ paths
    for (const m of read(out, p).matchAll(/\shref="([^"]*)"/g)) {
      const href = m[1];
      if (/^(https?|mailto):/.test(href)) continue;
      const [file, hash] = href.split('#');
      const target = file === '' ? p : file;
      assert.ok(existsSync(join(out, target)), `${p}: broken link ${href}`);
      if (hash && target.endsWith('.html')) assert.ok(ids.get(target)?.has(hash), `${p}: missing anchor ${href}`);
    }
  }
});

test('site: markdown is escaped, never passed through as HTML', () => {
  const root = tmp();
  mkdirSync(join(root, 'docs'));
  mkdirSync(join(root, 'site'));
  writeFileSync(join(root, 'site', 'published-version.txt'), '9.9.9\n');
  writeFileSync(join(root, 'package.json'), '{"version":"9.9.9"}');
  writeFileSync(join(root, 'site', 'index.html'), '<!doctype html><title>x</title>');
  writeFileSync(join(root, 'README.md'), '# Readme\n\nHello.\n');
  writeFileSync(
    join(root, 'docs', 'evil.md'),
    [
      '# <script>alert(1)</script> Evil',
      '',
      'Para <img src=x onerror=alert(2)> and <b>bold</b> and `<i>code</i>`.',
      '',
      '<div onclick="alert(3)">raw html block</div>',
      '',
      '[click](javascript:alert(4)) [data](data:text/html,<script>) [ok](https://example.com/?a=1&b="2")',
      '',
      '![img](javascript:alert(5)) ![bad" onerror="alert(6)](https://example.com/a.png)',
      '',
      '| a | <u>b</u> |',
      '| --- | --- |',
      '| <script>x</script> | `<s>` |',
      '',
      '- item <iframe src=//evil></iframe>',
      '',
      '```html',
      '<script>alert(7)</script>',
      '```',
      '',
    ].join('\n'),
  );
  const out = tmp();
  build(root, out);
  const page = read(out, 'evil.html');
  const body = page.slice(page.indexOf('<article>'), page.indexOf('</article>'));
  assert.doesNotMatch(body, /<script|<iframe|<div onclick|<b>|<u>|<s>|<i>|<img src="x"/i);
  assert.doesNotMatch(body, /href="javascript:|href="data:|src="javascript:/i);
  assert.doesNotMatch(body, /"\s+onerror=/);
  assert.match(body, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(body, /&lt;div onclick=&quot;alert\(3\)&quot;&gt;/);
  assert.match(body, /href="https:\/\/example\.com\/\?a=1&amp;b=&quot;2&quot;"/);
  assert.match(page, /<title>[^<]*&lt;script&gt;[^<]*<\/title>/);
});

test('site: build is deterministic', () => {
  const a = tmp();
  const b = tmp();
  build(repo, a);
  build(repo, b);
  for (const f of readdirSync(a)) assert.equal(read(a, f), read(b, f), f);
});

test('llms: generator is deterministic and under 300 KB; llms.txt links point at real files', async () => {
  const mod: any = await import(pathToFileURL(join(repo, 'scripts', 'make-llms.mjs')).href);
  const a: string = mod.generate(repo);
  assert.equal(a, mod.generate(repo));
  assert.ok(Buffer.byteLength(a) < 300 * 1024);
  assert.ok(a.includes('Source file: README.md') && a.includes('Source file: WHY.md') && a.includes('Source file: docs/trust.md'));
  assert.ok(!a.includes('\r'));
  assert.ok(existsSync(join(repo, 'llms-full.txt')));
  const txt = readFileSync(join(repo, 'llms.txt'), 'utf8');
  assert.match(txt, /^# okproof\n\n> /);
  const summary = txt.split('## Start here')[0]!;
  for (const verdict of VERDICTS) {
    assert.ok(summary.includes('`' + verdict + '`'), `short index lists ${verdict}`);
  }
  assert.match(summary, /ordinary ledgers are unsigned/i);
  assert.match(summary, /optional.*attestations/i);
  for (const m of txt.matchAll(/blob\/main\/([^)#]+)\)/g)) {
    assert.ok(existsSync(join(repo, m[1])), `llms.txt links to missing ${m[1]}`);
  }
});

test('site: the inline markdown scanners are linear on hostile input', async () => {
  const mod: any = await import(pathToFileURL(script).href);
  const ctx = () => ({ ids: new Map(), title: undefined, link: (u: string) => u, image: (u: string) => u });
  const n = 40000;
  const hostile: Record<string, string> = {
    brackets: '['.repeat(n),
    openLinks: '[a](x '.repeat(n / 6),
    nested: '[a]('.repeat(n / 4),
    unclosedUrls: '[a](x'.repeat(n / 5) + ' '.repeat(n),
    images: '![a](b "'.repeat(n / 8),
    ticks: '`'.repeat(n),
    spans: '`a'.repeat(n / 2),
    stars: '*a '.repeat(n / 3),
    doubleStars: '**a '.repeat(n / 4),
    headingBlanks: '# a' + ' '.repeat(n) + 'x',
    headingLinks: '# ' + '['.repeat(n),
    headingHashes: '# a' + ' #'.repeat(n / 2) + 'x',
    mixed: '`*[!(]) "'.repeat(n / 9),
  };
  for (const [name, text] of Object.entries(hostile)) {
    const t0 = performance.now();
    mod.renderBlocks(text, ctx());
    const ms = performance.now() - t0;
    assert.ok(ms < 1000, `${name} took ${Math.round(ms)} ms`);
  }
});

test('site: inline markdown renders links, images, code spans, strong and emphasis as before', async () => {
  const mod: any = await import(pathToFileURL(script).href);
  const ctx = { ids: new Map(), title: undefined, link: (u: string) => u, image: (u: string) => (u.startsWith('x') ? null : `I/${u}`) };
  const r = (s: string): string => mod.renderBlocks(s, ctx);
  assert.equal(r('a [t](u "ti") b ![alt](p) ![gone](x1) ``c ` d`` **s** *e* _x_'), '<p>a <a href="u">t</a> b <img src="I/p" alt="alt" loading="lazy"> gone <code>c ` d</code> <strong>s</strong> <em>e</em> _x_</p>');
  assert.equal(r('[a](b'), '<p>[a](b</p>');
  assert.equal(r('[](b) ** x ** *a*b'), '<p>[](b) ** x ** *a*b</p>');
  assert.equal(r('# [h](u) `c` ##'), '<h1 id="h-c"><a href="u">h</a> <code>c</code></h1>');
});

test('the README hero block (raw HTML for GitHub) never appears as text on the docs site', async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { withoutHtmlHeader } = await import(pathToFileURL(join(root, 'scripts', 'build-site.mjs')).href);
  const md = readFileSync(join(root, 'README.md'), 'utf8');
  const cleaned = withoutHtmlHeader(md);
  assert.ok(md.startsWith('<p align="center">'), 'the README starts with the hero block');
  assert.ok(!cleaned.includes('<picture>') && !cleaned.includes('<p align'), 'the whole block, including its links, is dropped');
  assert.ok(cleaned.trimStart().startsWith('# okproof'), 'the heading is what is left at the top');
});

test('site: every page has a skip link, a main target and a content security policy', () => {
  const out = tmp();
  build(repo, out);
  for (const p of html(out)) {
    const t = read(out, p);
    assert.match(t, /class="skip-link" href="#main"/, `${p} skip link`);
    assert.match(t, /<main id="main"/, `${p} main target`);
    assert.match(t, /http-equiv="Content-Security-Policy"/, `${p} CSP`);
  }
  assert.match(readFileSync(join(repo, 'site', 'style.css'), 'utf8'), /:focus-visible/);
});
