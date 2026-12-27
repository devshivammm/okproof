import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { test } from 'node:test';
import { Browser, findChrome } from '../src/driver/index.js';

const repo = process.cwd();
const keyPages = ['index.html', 'reference.html', 'readme.html', 'enterprise-rollout.html', 'trust.html'];
const build = (root: string, out: string) => {
  const result = spawnSync(process.execPath, [join(repo, 'scripts/build-site.mjs'), '--root', root, '--out', out], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
};
const nav = (html: string, label: string) => html.match(new RegExp('<nav aria-label="' + label + '">([\\s\\S]*?)</nav>'))?.[1] ?? '';
const links = (html: string) => [...html.matchAll(/<a href="([^"]+)"[^>]*>/g)].map(m => m[1]!);

test('site shares desktop and mobile navigation, actual section targets, and repository-owned branding', t => {
  const out = mkdtempSync(join(tmpdir(), 'okproof-site-layout-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  build(repo, out);
  assert.deepEqual(readFileSync(join(out, 'brand.svg')), readFileSync(join(repo, 'docs/assets/evidence-gate/logo-light.svg')));
  assert.deepEqual(readFileSync(join(out, 'favicon.svg')), readFileSync(join(repo, 'docs/assets/evidence-gate/favicon.svg')));
  for (const file of readdirSync(out).filter(f => f.endsWith('.html') && f !== '404.html')) {
    const html = readFileSync(join(out, file), 'utf8');
    assert.match(html, /<main id="main" class="wrap (?:doc|showcase)" tabindex="-1">/);
    assert.match(html, /<details class="mobile-menu"><summary>Menu<\/summary>/);
    assert.match(html, /<img src="brand\.svg" alt="okproof"/);
    assert.deepEqual(links(nav(html, 'Mobile navigation')), [...links(nav(html, 'Main')), ...links(nav(html, 'On this page'))], file);
    for (const href of links(nav(html, 'On this page'))) {
      assert.ok(href.startsWith('#'));
      assert.ok(html.includes('id="' + href.slice(1) + '"'), file + ': ' + href);
    }
    assert.doesNotMatch(html, /\{\{siteHeader\}\}|data-theme="(?:auto|dark)"/);
    assert.match(html, /default-src 'none'; style-src 'self'; img-src 'self' data: https:; base-uri 'none'; form-action 'none'/);
  }
});

test('site does not create dead optional navigation or depend on branding absent from a minimal source tree', t => {
  const root = mkdtempSync(join(tmpdir(), 'okproof-site-layout-minimal-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'site'));
  writeFileSync(join(root, 'site/published-version.txt'), '0.6.2\n');
  writeFileSync(join(root, 'site/index.html'), '<html>{{siteHeader}}</html>');
  writeFileSync(join(root, 'README.md'), '# Reference\n\n## Section\n\nDocumentation.');
  const out = join(root, 'out');
  build(root, out);
  const html = readFileSync(join(out, 'reference.html'), 'utf8');
  assert.match(html, /<a class="brand" href="index.html">okproof<\/a>/);
  assert.ok(!existsSync(join(out, 'brand.svg')));
  assert.deepEqual(links(nav(html, 'Main')).filter(href => !href.startsWith('https:')), ['index.html', 'reference.html']);
  assert.deepEqual(links(nav(html, 'On this page')), ['#section']);
});

test('Pages only uses the local recorded poster for the byte-identical pinned image', t => {
  const root = mkdtempSync(join(tmpdir(), 'okproof-site-poster-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'site'));
  mkdirSync(join(root, 'docs', 'assets'), { recursive: true });
  writeFileSync(join(root, 'site/published-version.txt'), '0.6.2\n');
  writeFileSync(join(root, 'site/index.html'), '<html>{{enterprisePoster}}</html>');
  const pinned = 'https://raw.githubusercontent.com/okproof/okproof/3c20994c346181ab4088e844e08b43d23dfe6aa2/docs/assets/enterprise-rollout-poster.png';
  const other = 'https://raw.githubusercontent.com/okproof/okproof/v0.6.2/docs/assets/enterprise-rollout-poster.png';
  writeFileSync(join(root, 'README.md'), '# Reference\n\n![Actual replay](' + pinned + ')\n\n![Other image](' + other + ')');
  const poster = readFileSync(join(repo, 'docs/assets/enterprise-rollout-poster.png'));
  const source = join(root, 'docs/assets/enterprise-rollout-poster.png'), out = join(root, 'out');
  writeFileSync(source, poster);
  build(root, out);
  let html = readFileSync(join(out, 'reference.html'), 'utf8');
  assert.ok(html.includes('src="enterprise-rollout-poster.png" alt="Actual replay"'));
  assert.ok(html.includes('src="' + other + '" alt="Other image"'));
  assert.deepEqual(readFileSync(join(out, 'enterprise-rollout-poster.png')), poster);
  writeFileSync(source, Buffer.concat([poster, Buffer.from('different bytes')]));
  build(root, out);
  html = readFileSync(join(out, 'reference.html'), 'utf8');
  assert.ok(html.includes('src="' + pinned + '" alt="Actual replay"'));
});

const skip = !findChrome() ? 'no Chrome found' : typeof globalThis.WebSocket !== 'function' ? 'needs Node 22' : false;
test('Pages layout fits desktop/mobile, follows light theme, and exposes a keyboard-operable native menu', { skip, timeout: 90000 }, async t => {
  const out = mkdtempSync(join(tmpdir(), 'okproof-site-layout-browser-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  build(repo, out);
  const files = new Set(readdirSync(out));
  const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0]!.replace(/^\/okproof\//, '');
    if (!files.has(path)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'text/plain' }).end(readFileSync(join(out, path)));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const browser = await Browser.launch();
  try {
    for (const file of keyPages) for (const {width, height} of [
      ...[360, 390, 768, 1280, 1440].map(width => ({width, height: 900})),
      ...(file === 'index.html' ? [{width:320,height:240},{width:1024,height:500}] : []),
    ]) {
      const page = await browser.newPage();
      try {
        await page.setViewport(width, height);
        await browser.cdp.send('Emulation.setEmulatedMedia', { features: [
          { name: 'prefers-color-scheme', value: 'dark' }, { name: 'prefers-reduced-motion', value: 'reduce' },
        ] }, page.sessionId);
        await page.goto(`http://127.0.0.1:${address.port}/okproof/${file}`);
        const layout = await page.evaluate<{ scroll: number; client: number; theme: string; desktop: boolean; mobile: boolean; motion: string; sticky: string; brand: boolean }>(`(() => {
          const visible = selector => { const r = document.querySelector(selector)?.getBoundingClientRect(); return !!r?.width && !!r?.height; };
          return { scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth,
            theme: getComputedStyle(document.body).backgroundColor,
            desktop: visible('nav[aria-label="Main"]'), mobile: visible('.mobile-menu summary'),
            motion: getComputedStyle(document.querySelector('main')).animationName,
            sticky: getComputedStyle(document.querySelector('header')).position,
            brand: document.querySelector('.brand img').naturalWidth > 0 };
        })()`);
        assert.ok(layout.scroll <= layout.client + 1, file + ' at ' + width + ': horizontal overflow');
        assert.equal(layout.theme, 'rgb(255, 255, 255)', 'OS dark does not invert Pages');
        assert.equal(layout.desktop, width > 1024);
        assert.equal(layout.mobile, width <= 1024);
        assert.equal(layout.motion, 'none');
        assert.equal(layout.sticky, 'sticky');
        assert.ok(layout.brand, 'local brand renders');
        if (width <= 1024) {
          await page.evaluate('document.querySelector(".mobile-menu summary").focus()');
          await page.press('Enter');
          assert.equal(await page.evaluate('document.querySelector(".mobile-menu").open'), true);
          await page.press('Tab');
          assert.equal(await page.evaluate('document.activeElement.closest(".mobile-menu nav") !== null'), true);
          assert.equal(await page.evaluate('getComputedStyle(document.activeElement).outlineStyle'), 'solid');
          assert.ok(await page.evaluate<boolean>('[...document.querySelectorAll(".mobile-menu nav a")].every(a => a.getBoundingClientRect().height >= 44)'));
          if (file === 'index.html') {
            await page.evaluate(`document.querySelector('.mobile-menu a[href="#evidence-levels"]').focus()`);
            await page.press('Enter');
            assert.equal(await page.evaluate('location.hash'), '#evidence-levels');
            const section = await page.evaluate<{ headerTop: number; headerBottom: number; targetTop: number; targetBottom: number; viewport: number; menuTop: number }>(`(() => {
              const header = document.querySelector('header').getBoundingClientRect();
              const target = document.querySelector('#evidence-levels').getBoundingClientRect();
              const menu = document.querySelector('.mobile-menu summary').getBoundingClientRect();
              return {headerTop:header.top, headerBottom:header.bottom,targetTop:target.top,targetBottom:target.bottom,viewport:innerHeight,menuTop:menu.top};
            })()`);
            assert.ok(section.headerTop >= -1 && section.menuTop >= 0, 'menu remains accessible after a same-page jump');
            assert.ok(section.targetTop >= section.headerBottom - 1 && section.targetBottom <= section.viewport + 1, 'section heading is not obscured by expanded menu');
            assert.equal(await page.evaluate('document.querySelector(".mobile-menu").open'), true);
            await page.press('Tab');
            const nextFocus = await page.evaluate<{top:number; headerBottom:number}>(`({top:document.activeElement.getBoundingClientRect().top,headerBottom:document.querySelector('header').getBoundingClientRect().bottom})`);
            assert.ok(nextFocus.top >= nextFocus.headerBottom - 1, 'next keyboard target remains unobscured');
            await page.evaluate('window.scrollBy(0, 140)');
            assert.ok(await page.evaluate<boolean>(`Math.abs(document.querySelector('header').getBoundingClientRect().top) <= 1`), 'expanded menu remains sticky after scrolling');
          }
          await page.evaluate('document.querySelector(".mobile-menu summary").focus()');
          await page.press('Enter');
          assert.equal(await page.evaluate('document.querySelector(".mobile-menu").open'), false);
        }
        await page.evaluate('document.querySelector(".skip-link").focus()');
        await page.press('Enter');
        assert.equal(await page.evaluate('document.activeElement.id'), 'main');
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});
