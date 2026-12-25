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

const skip = !findChrome() ? 'no Chrome found' : typeof globalThis.WebSocket !== 'function' ? 'needs Node 22' : false;

test('ordinary long run labels wrap in printed proof histories without clipping verdicts or changing screen scrolling', { skip, timeout: 60_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-history-print-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const proof = parseProof('## #77 Palette\n- [ ] {#color} Trim color token\n- [ ] {#shape} Select round shape\n- [ ] {#width} Measure token width\n');
  const states = ['complete', 'missing', 'incomplete', 'failure'] as const;
  const ledgers = states.map(state => buildLedger(proof, [
    { title: 'color [okproof:77.color]', status: 'passed', assertions: 1 },
    { title: 'shape [okproof:77.shape]', status: state === 'failure' ? 'failed' : 'passed', assertions: 1 },
    ...(state === 'missing' ? [] : [{ title: 'width [okproof:77.width]', status: 'passed' as const, assertions: 1 }]),
  ]));
  const before = JSON.stringify(ledgers);
  const browser = await Browser.launch();
  try {
    for (const kind of ['camel', 'underscore', 'compact'] as const) for (const count of [2, 3, 4]) {
      const runs = states.slice(0, count).map((state, i) => {
        const prefix = kind === 'camel' ? 'WorkflowArtifactReleaseVerificationEnvironment' : kind === 'underscore' ? 'workflow_artifact_release_verification_environment_' : '';
        const ledger = ledgers[i]!;
        return { label: prefix ? prefix + state + '/ledger-77.json' : state + '.json', ledger, sha256: createHash('sha256').update(JSON.stringify(ledger)).digest('hex') };
      });
      const file = join(dir, `${kind}-${count}.html`);
      await writeFile(file, buildProofPage(runs));
      for (const theme of ['light', 'dark'] as const) {
        const page = await browser.newPage();
        try {
          await page.setViewport(360, 840);
          await browser.cdp.send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-color-scheme', value: theme }] }, page.sessionId);
          await page.goto(pathToFileURL(file).href);
          const layout = () => page.evaluate<{ labels: string[]; rows: string[][]; wrap: string[]; clip: boolean; scroll: number; width: number; tokens: boolean }>(`(() => {
            const region = document.querySelector('[aria-label="Criterion history for issue #77"]');
            const table = region.querySelector('table');
            const headers = [...table.tHead.rows[0].cells];
            const data = [...table.tBodies[0].rows].map(row => [...row.cells]);
            const bounds = region.getBoundingClientRect();
            const rects = cell => { const range = document.createRange(); range.selectNodeContents(cell); return [...range.getClientRects()]; };
            const clip = [...headers, ...data.flat()].some(cell => rects(cell).some(rect => rect.left < bounds.left - 1 || rect.right > bounds.right + 1));
            const tokens = data.every(row => [row[0], ...row.slice(2)].every(cell => new Set(rects(cell).filter(r=>r.height>0).map(r=>Math.round(r.top))).size === 1));
            return {labels:headers.slice(2).map(c=>c.textContent),rows:data.map(row=>row.slice(2).map(c=>c.textContent)),wrap:headers.map(c=>getComputedStyle(c).overflowWrap),
              clip,scroll:region.scrollWidth,width:region.clientWidth,tokens};
          })()`);
          const screen = await layout();
          assert.deepEqual(screen.labels, runs.map(r => r.label));
          assert.deepEqual(screen.rows, proof.criteria.map(c => runs.map(r => r.ledger.entries.find(e => e.id === c.id)!.verdict)));
          assert.ok(screen.wrap.every(v => v === 'normal'));
          if (kind !== 'compact') assert.ok(screen.scroll > screen.width, 'wide screen history remains locally scrollable');
          await page.press('Tab');
          await page.press('Enter');
          assert.equal(await page.evaluate('document.activeElement.id'), 'issue-1');
          await page.press('Tab');
          assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-label")'), 'Criterion history for issue #77');
          assert.equal(await page.evaluate('getComputedStyle(document.activeElement).outlineStyle'), 'solid');

          // Printable widths of portrait A4 and Letter with 0.4-inch margins.
          for (const width of [717, 739]) {
            await page.setViewport(width, 840);
            await browser.cdp.send('Emulation.setEmulatedMedia', { media: 'print', features: [{ name: 'prefers-color-scheme', value: theme }] }, page.sessionId);
            const printed = await layout();
            assert.deepEqual(printed.labels, screen.labels);
            assert.deepEqual(printed.rows, screen.rows);
            assert.ok(!printed.clip && printed.scroll <= printed.width, `${kind}/${count}/${theme}/${width}: printable labels and verdicts are not clipped`);
            assert.ok(printed.tokens, 'criterion IDs and verdict tokens stay intact');
            assert.deepEqual(printed.wrap, ['normal', 'normal', ...runs.map(() => 'anywhere')]);
          }
        } finally { await page.close(); }
      }
    }
  } finally { await browser.close(); }
  assert.equal(JSON.stringify(ledgers), before);
});
