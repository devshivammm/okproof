import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { Browser, findChrome } from '../src/driver/index.js';
import { buildLedger, VERDICTS } from '../src/ledger.js';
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

test('report tables keep fixed heading and verdict words intact with local scrolling and long text wrapping', { skip, timeout: 60_000 }, async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'okproof-table-words-'));
  const proof = parseProof('## #42 Toy palette\n- [ ] {#blue} Includes blue\n- [ ] {#green} Includes green\n- [ ] {#red} Includes red\n');
  const complete = buildLedger(proof, ['blue', 'green', 'red'].map(color => ({ title: `${color} [okproof:42.${color}]`, status: 'passed', assertions: 1 })));
  const long = 'ArtifactToken'.repeat(12);
  const browser = await Browser.launch();
  try {
    for (const variant of ['ordinary', 'long'] as const) {
      const failed = buildLedger(proof, [{ title: 'blue [okproof:42.blue]', status: 'passed', assertions: 1 }, { title: `${variant === 'long' ? long : 'green'} [okproof:42.green]`, status: 'failed', assertions: 1 }]);
      // A saved-view fixture may display all known verdicts without claiming a gate produced them together.
      const recorded = { ...failed, entries: [...failed.entries, ...VERDICTS.filter(v => !failed.entries.some(e => e.verdict === v)).map((verdict, i) => ({ id: `42.display-${i}`, text: 'Recorded criterion', verdict, tests: [], level: 0 as const, required: 2 as const }))] };
      const path = join(tmp, variant + '.html');
      await writeFile(path, buildReportHtml([{ label: 'pass/ledger-42.json', ledger: complete }, { label: variant === 'long' ? long + '.json' : 'blocked/ledger-42.json', ledger: recorded }]));
      for (const theme of ['light', 'dark'] as const) for (const width of [320, 360, 768, 1440]) {
        const page = await browser.newPage();
        try {
          await page.setViewport(width, 840);
          await browser.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, page.sessionId);
          await page.goto(pathToFileURL(path).href);
          const layout = await page.evaluate<{ client: number; scroll: number; broken: string[]; wrapping: boolean; localOverflow: boolean; verdicts: string[] }>(`(() => {
            const splitWords = element => {
              const all = [];
              const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
              for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
                for (const match of node.textContent.matchAll(/\\S+/g)) {
                  const range = document.createRange();
                  range.setStart(node, match.index);
                  range.setEnd(node, match.index + match[0].length);
                  if (new Set(Array.from(range.getClientRects(), r => Math.round(r.top))).size > 1) all.push(match[0]);
                }
              }
              return all;
            };
            const fixed = [...document.querySelectorAll('.wrap th[scope="col"], .wrap td:is(.met,.failed,.unproven,.untested,.insufficient,.flaky,.partial,.wrong-build), .wrap td > span:is(.met,.failed)')];
            const free = [...document.querySelectorAll('.wrap th[scope="row"], .wrap td:last-child')].filter(e => e.textContent.includes('${long}'));
            const latest = document.querySelector('[aria-label="Latest supplied run for issue #42"]');
            return {
              client: document.documentElement.clientWidth,
              scroll: document.documentElement.scrollWidth,
              broken: fixed.flatMap(splitWords),
              verdicts: [...document.querySelectorAll('[aria-label="Criteria for issue #42"] tbody tr td:nth-child(3)')].map(e => e.textContent),
              wrapping: free.some(e => splitWords(e).some(w => w.includes('${long}'))),
              localOverflow: latest.scrollWidth > latest.clientWidth,
            };
          })()`);
          assert.ok(layout.scroll <= layout.client, `${variant}/${theme}/${width}: whole-page overflow`);
          assert.deepEqual([...new Set(layout.verdicts)].sort(), [...VERDICTS].sort(), 'all known verdicts appear in the criteria table');
          assert.deepEqual(layout.broken, [], `${variant}/${theme}/${width}: fixed words split across lines`);
          if (width <= 360) {
            assert.ok(layout.localOverflow, 'narrow table remains locally scrollable');
            if (variant === 'long') assert.ok(layout.wrapping, 'long run or test text still wraps');
            await page.press('Tab');
            assert.equal(await page.evaluate('document.activeElement.getAttribute("href")'), '#issue-1');
            await page.press('Enter');
            await page.press('Tab'); // source details
            await page.press('Tab');
            assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-label")'), 'Latest supplied run for issue #42');
            assert.equal(await page.evaluate('getComputedStyle(document.activeElement).outlineStyle'), 'solid');
            await page.press('ArrowRight');
            assert.ok(await page.evaluate<boolean>('new Promise(resolve => setTimeout(() => resolve(document.activeElement.scrollLeft > 0), 300))'), 'keyboard scrolls the table itself');
          }
        } finally { await page.close(); }
      }
    }
  } finally { await browser.close(); await rm(tmp, { recursive: true, force: true }); }
});
