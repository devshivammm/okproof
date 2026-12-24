import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { Browser, findChrome } from '../src/driver/index.js';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { buildReportHtml } from '../src/report.js';

const skip = !findChrome() ? 'no Chrome found' : typeof globalThis.WebSocket !== 'function' ? 'needs Node 22' : false;

test('status-first report keeps the decision and blockers readable on narrow and wide viewports in both themes', { skip, timeout: 60_000 }, async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'okproof-status-first-'));
  const proof = parseProof('## #42 Toy palette\n- [ ] {#blue} Includes blue\n- [ ] {#green} Includes green\n- [ ] {#red} Includes red\n');
  const ledger = buildLedger(proof, [{ title: 'blue [okproof:42.blue]', status: 'passed', assertions: 1 }, { title: 'green [okproof:42.green]', status: 'failed', assertions: 1 }]);
  const path = join(tmp, 'report.html');
  await writeFile(path, buildReportHtml([{ label: 'local fixture', ledger }]));
  const browser = await Browser.launch();
  try {
    for (const theme of ['light', 'dark'] as const) for (const width of [360, 1200]) {
      const page = await browser.newPage();
      try {
        await page.setViewport(width, 840);
        await browser.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, page.sessionId);
        await page.goto(pathToFileURL(path).href);
        const layout = await page.evaluate<{ width: number; scroll: number; decision: string; counts: string; blockerTop: number; tableTop: number; blockers: string[]; tableLabel: string }>(`({ width: innerWidth, scroll: document.documentElement.scrollWidth, decision: document.querySelector('.report-decision').innerText, counts: document.querySelector('.report-counts').innerText, blockerTop: document.querySelector('.report-attention').getBoundingClientRect().top, tableTop: document.querySelector('[aria-label="Criteria for issue #42"]').getBoundingClientRect().top, blockers: Array.from(document.querySelectorAll('.report-attention .report-status'), n => n.textContent), tableLabel: document.querySelector('[aria-label="Criteria for issue #42"]').getAttribute('aria-label') })`);
        assert.ok(layout.scroll <= layout.width, `${theme}/${width}: whole-page horizontal overflow ${layout.scroll}`);
        assert.match(layout.decision, /not proven/i);
        assert.match(layout.decision, /1 \/ 3 criteria met/);
        assert.deepEqual(layout.blockers, ['failed', 'untested']);
        assert.ok(layout.blockerTop < layout.tableTop, 'blockers precede the full criteria table');
        assert.equal(layout.tableLabel, 'Criteria for issue #42');
        await page.press('Tab');
        assert.equal(await page.evaluate('document.activeElement.getAttribute("href")'), '#issue-1');
        await page.press('Tab');
        assert.equal(await page.evaluate('document.activeElement.getAttribute("href")'), '#criteria-1');
        await page.press('Enter');
        assert.equal(await page.evaluate('document.activeElement.id'), 'criteria-1');
        await page.press('Tab');
        assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-label")'), 'Criteria for issue #42');
      } finally { await page.close(); }
    }
  } finally { await browser.close(); await rm(tmp, { recursive: true, force: true }); }
});
