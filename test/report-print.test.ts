import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { Browser, findChrome } from '../src/driver/index.js';
import type { Ledger } from '../src/ledger.js';
import { cleanEnv } from './helpers/clean-env.js';

const skip = !findChrome() ? 'no Chrome found' : typeof globalThis.WebSocket !== 'function' ? 'needs Node 22' : false;
const cli = join(process.cwd(), 'dist/src/cli.js');

test('saved report prints with readable light colors in either theme without changing the screen or stored evidence', { skip, timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-report-print-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const runs: { path: string; bytes: Buffer }[] = [];
  for (const state of ['complete', 'advisory', 'partial', 'failure'] as const) {
    const cwd = join(root, state);
    await mkdir(join(cwd, '.okproof'), { recursive: true });
    await writeFile(join(cwd, '.okproof/77.md'), '## #77 Palette\n- [ ] {#color} Trim color to blue\n- [ ] {#shape} Select round shape\n');
    await writeFile(join(cwd, 'palette.test.mjs'), [
      "import { test } from 'node:test'; import assert from 'node:assert/strict';",
      "test('trim color [okproof:77.color]', () => assert.equal(' blue '.trim(), 'blue'));",
      ...(state === 'partial' ? [] : [`test('shape [okproof:77.shape]', () => assert.equal('${state === 'failure' ? 'square' : 'round'}', 'round'));`]),
      ...(state === 'complete' ? ["test('extra trim [okproof:77.color]', () => assert.equal(' blue '.trim(), 'blue'));"] : []),
    ].join('\n'));
    const native = spawnSync(process.execPath, ['--test', '--test-reporter=junit', 'palette.test.mjs'], { cwd, env, encoding: 'utf8' });
    assert.equal(native.status, state === 'failure' ? 1 : 0, native.stderr);
    await writeFile(join(cwd, 'results.xml'), native.stdout);
    const opts = state === 'partial' || state === 'advisory' ? ['--baseline', '3'] : [];
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8' });
    const ingest = run('ingest', 'results.xml', ...opts);
    assert.equal(ingest.status, 0, ingest.stderr);
    const gate = run('gate', '--results', 'results.xml', ...opts);
    assert.equal(gate.status, state === 'failure' || state === 'partial' ? 1 : 0, gate.stderr);
    const bytes = await readFile(join(cwd, '.okproof/ledger-77.json'));
    const ledger = JSON.parse(bytes.toString()) as Ledger;
    assert.deepEqual(ledger.entries.map(e => e.verdict), ['met', state === 'failure' ? 'failed' : state === 'partial' ? 'partial' : 'met']);
    assert.equal(!!ledger.incomplete?.length, state === 'partial' || state === 'advisory');
    const path = join(root, state + '.json');
    await writeFile(path, bytes);
    runs.push({ path, bytes });
  }
  const browser = await Browser.launch();
  try {
    // Complete, advisory, partial and failure are all native saved runs. Exercise
    // both a proven latest run and a failed latest run with the same history.
    for (const [index, order] of [[0, [0, 1, 2, 3]], [1, [3, 2, 0, 1]]] as const) {
      const file = join(root, `report-${index}.html`);
      const report = spawnSync(process.execPath, [cli, 'report', '--out', file, ...order.map(i => runs[i]!.path)], { cwd: root, env, encoding: 'utf8' });
      assert.equal(report.status, 0, report.stderr);
      let lightPalette: string[] | undefined;
      let lightLogo: string | undefined;
      for (const theme of ['light', 'dark'] as const) {
        const page = await browser.newPage();
        try {
          const media = async (mode: 'screen' | 'print' | '') => browser.cdp.send('Emulation.setEmulatedMedia', { media: mode, features: [{ name: 'prefers-color-scheme', value: theme }] }, page.sessionId);
          await media('screen');
          await page.setViewport(360, 840);
          await page.goto(pathToFileURL(file).href);
          const palette = () => page.evaluate<string[]>(`(() => { const style = getComputedStyle(document.documentElement); return ['--bg','--fg','--mute','--line','--ok','--bad','--warn','--link'].map(name => style.getPropertyValue(name).trim()); })()`);
          const content = () => page.evaluate<string[]>(`[...document.querySelectorAll('.report-decision, .run-advisories, .report-attention, table')].map(e => e.textContent)`);
          const logo = () => page.evaluate<string>(`getComputedStyle(document.querySelector('h1'), '::before').backgroundImage`);
          const screenPalette = await palette();
          const screenLogo = await logo();
          if (theme === 'light') {
            lightPalette = screenPalette;
            lightLogo = screenLogo;
          } else {
            assert.notDeepEqual(screenPalette, lightPalette, 'dark screen palette is preserved');
            assert.notEqual(screenLogo, lightLogo, 'dark screen logo is preserved');
          }
          const screen = await content();
          assert.match(screen.join(' '), /Recorded incomplete-run advisory/);
          await page.press('Tab');
          await page.press('Tab');
          assert.equal(await page.evaluate('document.activeElement.getAttribute("href")'), '#criteria-1');
          await page.press('Enter');
          await page.press('Tab');
          assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-label")'), 'Criteria for issue #77');
          assert.equal(await page.evaluate('getComputedStyle(document.activeElement).outlineStyle'), 'solid');
          for (const [width, paperWidth, paperHeight] of [[717, 8.27, 11.69], [739, 8.5, 11]]) {
            await page.setViewport(width!, 840);
            await media('print');
            assert.deepEqual(await palette(), lightPalette, 'print uses the same light palette in both themes');
            assert.equal(await logo(), lightLogo, 'the printed logo uses the light-background mark in both themes');
            assert.deepEqual(await content(), screen, 'print keeps the recorded verdicts and advisory');
            // Let Chromium select print media itself for the real PDF.
            await media('');
            for (const printBackground of [false, true]) {
              const pdf = await browser.cdp.send<{ data: string }>('Page.printToPDF', {
                printBackground, displayHeaderFooter: false, paperWidth, paperHeight,
                marginTop: .4, marginBottom: .4, marginLeft: .4, marginRight: .4,
              }, page.sessionId);
              assert.equal(Buffer.from(pdf.data, 'base64').subarray(0, 5).toString(), '%PDF-');
            }
          }
          await media('screen');
          assert.deepEqual(await palette(), screenPalette, 'returning from print restores the same screen theme');
          assert.equal(await logo(), screenLogo, 'returning from print restores the same screen logo');
        } finally { await page.close(); }
      }
    }
  } finally { await browser.close(); }
  for (const run of runs) assert.deepEqual(await readFile(run.path), run.bytes);
});
