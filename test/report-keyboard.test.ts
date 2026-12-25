import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { Browser, findChrome } from '../src/driver/index.js';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const skip = !findChrome() ? 'no Chrome found' : typeof globalThis.WebSocket !== 'function' ? 'needs Node 22' : false;

test('report and proof page support keyboard jumps to headings and their data tables [okproof:138.3]', { skip, timeout: 60000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-report-keyboard-'));
  try {
    const proof = parseProof('## #7 Demo\n- [ ] First\n');
    const ledger = join(dir, 'ledger-7.json');
    await writeFile(ledger, JSON.stringify(buildLedger(proof, [{ title: 'demo [okproof:7.1]', status: 'passed', assertions: 1 }])));
    const browser = await Browser.launch();
    try {
      const active = (page: Awaited<ReturnType<Browser['newPage']>>) => page.evaluate<{ tag: string; id: string; href: string | null; label: string | null }>(
        '({tag:document.activeElement.tagName,id:document.activeElement.id,href:document.activeElement.getAttribute("href"),label:document.activeElement.getAttribute("aria-label")})',
      );
      for (const [command, fragment, caption] of [
        ['report', '#criteria-1', 'Criteria for issue #7'],
        ['page', '#issue-1', 'Criterion history for issue #7'],
      ] as const) {
        const output = join(dir, command + '.html');
        execFileSync(process.execPath, [cli, command, '--out', output, ledger]);
        for (const theme of ['light', 'dark'] as const) {
          const page = await browser.newPage();
          try {
            await browser.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, page.sessionId);
            await page.goto(pathToFileURL(output).href);
            const targets = await page.evaluate<Array<{ href: string; width: number; height: number; clickable: boolean }>>(`
              Array.from(document.querySelectorAll('main > nav a'), link => {
                const {x, y, width, height} = link.getBoundingClientRect();
                return {href: link.getAttribute('href'), width, height, clickable: link.contains(document.elementFromPoint(x + width / 2, y + height / 2))};
              })
            `);
            assert.ok(targets.length > 0);
            for (const { href, width, height, clickable } of targets) {
              assert.ok(width >= 24 && height >= 24, `${command} ${theme} ${href}: ${width} × ${height} CSS px`);
              assert.ok(clickable, `${command} ${theme} ${href}: the link receives pointer hits at its center`);
            }
            await page.press('Tab');
            if (command === 'report') await page.press('Tab'); // summary is the first jump
            assert.equal((await active(page)).href, fragment);
            assert.equal(await page.evaluate('getComputedStyle(document.activeElement).outlineStyle'), 'solid');
            await page.press('Enter');
            assert.equal((await active(page)).id, fragment.slice(1));
            assert.equal((await active(page)).tag, command === 'report' ? 'H3' : 'H2');
            await page.press('Tab');
            assert.equal((await active(page)).label, caption);
            assert.equal(await page.evaluate('getComputedStyle(document.activeElement).outlineStyle'), 'solid');
          } finally {
            await page.close();
          }
        }
      }
    } finally {
      await browser.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('saved report headings wrap long artifact filenames and issue titles without widening the document', { skip, timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-report-reflow-'));
  const long = 'WorkflowArtifact'.repeat(10);
  try {
    const proof = parseProof(`## #7 ${long}\n- [ ] First\n`);
    const ledger = join(dir, `${long}.json`);
    await writeFile(ledger, JSON.stringify(buildLedger(proof, [
      { title: 'demo [okproof:7.1]', status: 'passed', assertions: 1 },
    ])));
    const browser = await Browser.launch();
    try {
      for (const [command, heading] of [['report', '#criteria-1'], ['page', '#issue-1']] as const) {
        const output = join(dir, command + '.html');
        execFileSync(process.execPath, [cli, command, '--out', output, ledger]);
        for (const theme of ['light', 'dark'] as const) {
          const page = await browser.newPage();
          try {
            await page.setViewport(320, 840);
            await browser.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, page.sessionId);
            await page.goto(pathToFileURL(output).href);
            const layout = await page.evaluate<{ viewport: number; width: number; heading: string }>(`({
              viewport: document.documentElement.clientWidth,
              width: document.documentElement.scrollWidth,
              heading: document.querySelector('${heading}').textContent,
            })`);
            assert.ok(layout.heading.includes(long), 'the original title or filename is retained');
            assert.ok(layout.width <= layout.viewport, `${command}/${theme}: ${layout.width}px document in ${layout.viewport}px viewport`);
          } finally {
            await page.close();
          }
        }
      }
    } finally {
      await browser.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
