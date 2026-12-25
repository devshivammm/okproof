import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { Browser, findChrome } from '../src/driver/index.js';
import { buildLedger } from '../src/ledger.js';
import { buildProofPage } from '../src/proof-page.js';
import { parseProof } from '../src/proof.js';
import { buildReportHtml } from '../src/report.js';

const skip = !findChrome() ? 'no Chrome found' : typeof globalThis.WebSocket !== 'function' ? 'needs Node 22' : false;

test('proof-page digests fit the printable area without changing screen navigation or verdicts', { skip, timeout: 60_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-print-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const proof = parseProof('## #77 Palette\n- [ ] {#color} Trim color token\n- [ ] {#shape} Select round shape\n');
  const runs = (['complete', 'missing', 'failure'] as const).map(label => {
    const ledger = buildLedger(proof, [
      { title: 'color [okproof:77.color]', status: 'passed', assertions: 1 },
      ...(label === 'missing' ? [] : [{ title: 'shape [okproof:77.shape]', status: label === 'failure' ? 'failed' as const : 'passed' as const, assertions: 1 }]),
    ]);
    return { label: label + '.json', ledger, sha256: createHash('sha256').update(JSON.stringify(ledger)).digest('hex') };
  });
  const before = JSON.stringify(runs);
  const file = join(dir, 'page.html');
  await writeFile(file, buildProofPage(runs));
  const browser = await Browser.launch();
  try {
    // Printable widths of portrait A4 and Letter at 96 CSS pixels/inch with 0.4-inch margins.
    let lightPalette: string[] | undefined;
    for (const theme of ['light', 'dark'] as const) {
      const page = await browser.newPage();
      try {
        await page.setViewport(360, 840);
        await browser.cdp.send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-color-scheme', value: theme }] }, page.sessionId);
        await page.goto(pathToFileURL(file).href);
        const layout = () => page.evaluate<{ digests: string[]; wrap: string[]; outside: string; clip: boolean; scroll: number; width: number; verdicts: string[][] }>(`(() => {
          const region = document.querySelector('[aria-label="Ledger digests"]');
          const codes = [...region.querySelectorAll('td code')];
          const bounds = region.getBoundingClientRect();
          const clip = codes.some(code => {
            const range = document.createRange();
            range.selectNodeContents(code);
            return [...range.getClientRects()].some(rect => rect.left < bounds.left - 1 || rect.right > bounds.right + 1);
          });
          const history = document.querySelector('[aria-label="Criterion history for issue #77"]');
          return {digests: codes.map(code => code.textContent), wrap: codes.map(code => getComputedStyle(code).overflowWrap),
            outside: getComputedStyle(history.querySelector('code')).overflowWrap, clip, scroll: region.scrollWidth, width: region.clientWidth,
            verdicts: [...history.querySelectorAll('tbody tr')].map(row => [...row.cells].slice(2).map(cell => cell.textContent))};
        })()`);
        const palette = () => page.evaluate<string[]>(`(() => {
          const style = getComputedStyle(document.documentElement);
          return ['--bg','--fg','--mute','--line','--ok','--bad','--warn','--link'].map(name => style.getPropertyValue(name).trim());
        })()`);
        const screenPalette = await palette();
        if (theme === 'light') lightPalette = screenPalette;
        else assert.notDeepEqual(screenPalette, lightPalette, 'dark screen palette is preserved');
        const screen = await layout();
        assert.deepEqual(screen.digests, runs.map(r => r.sha256));
        assert.deepEqual(screen.wrap, ['normal', 'normal', 'normal']);
        assert.ok(screen.scroll > screen.width, 'wide digest table remains locally scrollable on screen');
        await page.press('Tab');
        await page.press('Tab');
        assert.equal(await page.evaluate('document.activeElement.getAttribute("href")'), '#verify-ledgers');
        await page.press('Enter');
        assert.equal(await page.evaluate('document.activeElement.id'), 'verify-ledgers');
        await page.press('Tab');
        assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-label")'), 'Ledger digests');
        assert.equal(await page.evaluate('getComputedStyle(document.activeElement).outlineStyle'), 'solid');

        for (const width of [717, 739]) {
          await page.setViewport(width, 840);
          await browser.cdp.send('Emulation.setEmulatedMedia', { media: 'print', features: [{ name: 'prefers-color-scheme', value: theme }] }, page.sessionId);
          assert.deepEqual(await palette(), lightPalette, 'print uses the readable light palette regardless of screen theme');
          const printed = await layout();
          assert.deepEqual(printed.digests, screen.digests);
          assert.deepEqual(printed.verdicts, screen.verdicts);
          assert.ok(!printed.clip && printed.scroll <= printed.width, 'all digest characters fit the printable area');
          assert.deepEqual(printed.wrap, ['anywhere', 'anywhere', 'anywhere']);
          assert.equal(printed.outside, screen.outside, 'criterion history styles are unchanged');
        }
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
  assert.equal(JSON.stringify(runs), before);
  assert.doesNotMatch(buildReportHtml(runs), /\[aria-label="Ledger digests"\] td code/);
});
