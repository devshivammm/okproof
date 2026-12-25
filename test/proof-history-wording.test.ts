import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { Browser, findChrome } from '../src/driver/index.js';
import { buildProofPage } from '../src/proof-page.js';
import { type Ledger } from '../src/ledger.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const skip = !findChrome() ? 'no Chrome found' : typeof globalThis.WebSocket !== 'function' ? 'needs Node 22' : false;

test('proof history preserves recorded verdicts, marks different wording and leaves absent cells alone', () => {
  const old: Ledger = { issue: '7', title: 'Colors', proven: true, entries: [
    { id: '7.color', text: 'A <blue> token', verdict: 'met', tests: [] },
    { id: '7.removed', text: 'Count', verdict: 'met', tests: [] },
  ] };
  const current: Ledger = { ...old, proven: false, entries: [
    { id: '7.color', text: 'A red token', verdict: 'failed', tests: [] },
    { id: '7.new', text: 'New text', verdict: 'met', tests: [] },
  ] };
  const first = { label: 'old', ledger: old, sha256: 'a'.repeat(64) };
  const last = { label: 'new', ledger: current, sha256: 'b'.repeat(64) };
  const before = JSON.stringify([first, last]);
  const html = buildProofPage([first, last]);
  assert.match(html, /A red token<\/td><td class="met">met<span class="history-wording mute">Recorded wording differs: A &lt;blue&gt; token<\/span><\/td><td class="failed">failed<\/td>/);
  assert.match(html, /<td class="met">met<\/td><td class="mute">Not in this run<\/td>/);
  assert.match(html, /<td class="mute">Not in this run<\/td><td class="met">met<\/td>/);
  assert.doesNotMatch(html, /A <blue>/);
  assert.match(html, /a{64}/);
  assert.match(html, /b{64}/);
  const reversed = buildProofPage([last, first]);
  assert.match(reversed, /A &lt;blue&gt; token<\/td><td class="failed">failed<span class="history-wording mute">Recorded wording differs: A red token<\/span><\/td><td class="met">met<\/td>/);
  assert.doesNotMatch(buildProofPage([first]), /<span class="history-wording mute">/);
  assert.equal(JSON.stringify([first, last]), before);
});

test('native saved history shows original wording next to its recorded verdict in either supplied order', { skip, timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-history-wording-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const long = 'RecordedToken'.repeat(20);
  const oldText = 'Selected color is blue';
  const newText = 'Selected color is red';
  const paths: string[] = [];
  const bytes: string[] = [];
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined });
  for (const [index, label] of ['old-blue', 'new-red'].entries()) {
    const cwd = join(root, label);
    await mkdir(join(cwd, '.okproof'), { recursive: true });
    const color = index === 0 ? 'blue' : 'red';
    const wording = index === 0 ? oldText : newText;
    await writeFile(join(cwd, '.okproof/7.md'), `## #7 Colors\n- [ ] {#color} ${wording}\n- [ ] {#long} ${index === 0 ? long + ' <literal>' : 'Short updated text'}\n`);
    const src = `import {test} from "node:test"; import assert from "node:assert/strict"; const parse = s => s.trim(); test("selected color [okproof:7.color]",()=>assert.equal(parse(" blue "),"${color}")); test("trim color [okproof:7.long]",()=>assert.equal(parse(" blue "),"blue"));`;
    await writeFile(join(cwd, 'colors.test.mjs'), src);
    const run = (args: string[]) => spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8' });
    assert.equal(run(['--test', '--test-reporter=junit', '--test-reporter-destination=results.xml', 'colors.test.mjs']).status, index);
    assert.equal(run([cli, 'ingest', 'results.xml']).status, 0);
    assert.equal(run([cli, 'gate', '--results', 'results.xml']).status, index);
    const path = join(cwd, '.okproof/ledger-7.json');
    paths.push(path);
    bytes.push(await readFile(path, 'utf8'));
  }
  const browser = await Browser.launch();
  try {
    for (const reverse of [false, true]) {
      const args = reverse ? [...paths].reverse() : paths;
      const file = join(root, 'page.html');
      const saved = spawnSync(process.execPath, [cli, 'page', '--out', file, ...args], { cwd: root, env, encoding: 'utf8' });
      assert.equal(saved.status, 0, saved.stdout + saved.stderr);
      const html = await readFile(file, 'utf8');
      for (const b of bytes) assert.ok(html.includes(createHash('sha256').update(b).digest('hex')));
      for (const theme of ['light', 'dark'] as const) for (const width of [360, 768, 1440]) {
        const page = await browser.newPage();
        try {
          await page.setViewport(width, 840);
          await browser.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, page.sessionId);
          await page.goto(pathToFileURL(file).href);
          const dom = await page.evaluate<{ text: string; prior: string; verdict: string; latest: string; latestNotice: boolean; client: number; scroll: number; annotationFits: boolean; literal: boolean }>(`(() => {
            const rows = [...document.querySelectorAll('[aria-label="Criterion history for issue #7"] tbody tr')];
            const a = rows.find(r => r.cells[0].textContent === '7.color');
            const b = rows.find(r => r.cells[0].textContent === '7.long');
            const annotation = a.cells[2].querySelector('.history-wording');
            const longNotice = b.cells[2].querySelector('.history-wording');
            return {text: a.cells[1].textContent, prior: annotation?.textContent ?? '', verdict: a.cells[2].firstChild.textContent, latest: a.cells[3].textContent, latestNotice: !!a.cells[3].querySelector('.history-wording'),
              client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth,
              annotationFits: !!longNotice && longNotice.scrollWidth <= longNotice.clientWidth,
              literal: ${reverse ? 'b.cells[1].textContent.includes("<literal>") && !b.cells[1].querySelector("literal")' : 'longNotice?.textContent.includes("<literal>") && !longNotice.querySelector("literal")'}};
          })()`);
          assert.equal(dom.text, reverse ? oldText : newText);
          assert.equal(dom.prior, 'Recorded wording differs: ' + (reverse ? newText : oldText));
          assert.equal(dom.verdict, reverse ? 'failed' : 'met');
          assert.equal(dom.latest, reverse ? 'met' : 'failed');
          assert.equal(dom.latestNotice, false);
          assert.ok(dom.scroll <= dom.client, 'history does not widen the page');
          assert.ok(dom.annotationFits, 'historical annotation wraps within its cell');
          assert.ok(dom.literal, 'literal wording survives as text');
          await page.press('Tab');
          assert.equal(await page.evaluate('document.activeElement.getAttribute("href")'), '#issue-1');
          await page.press('Enter');
          assert.equal(await page.evaluate('document.activeElement.id'), 'issue-1');
          await page.press('Tab');
          assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-label")'), 'Criterion history for issue #7');
          assert.equal(await page.evaluate('getComputedStyle(document.activeElement).outlineStyle'), 'solid');
        } finally { await page.close(); }
      }
    }
  } finally { await browser.close(); }
  for (const [i, path] of paths.entries()) assert.equal(await readFile(path, 'utf8'), bytes[i]);
});
