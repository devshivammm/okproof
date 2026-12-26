import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { Browser, findChrome } from '../src/driver/index.js';
import { checkBuild } from '../src/build-identity.js';
import { buildLedger, type Ledger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { buildReportHtml } from '../src/report.js';
import { cleanEnv } from './helpers/clean-env.js';

const skip = !findChrome() ? 'no Chrome found' : typeof globalThis.WebSocket !== 'function' ? 'needs Node 22' : false;
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const complete: Ledger = { issue: '77', title: 'Palette', proven: true, entries: [
  { id: '77.color', text: 'Trim color token', verdict: 'met', level: 2, required: 2, tests: [] },
  { id: '77.width', text: 'Measure token width', verdict: 'met', level: 2, required: 2, tests: [] },
] };
const partial: Ledger = { ...complete, proven: false, incomplete: ['1 testcase is fewer than the baseline of 3'], entries: [
  complete.entries[0]!,
  { id: '77.width', text: 'Measure token width', verdict: 'partial', level: 0, required: 2, tests: [],
    reason: 'no test claimed this in a run that looks incomplete', gaps: ['add a test whose title carries [okproof:77.width] and make it pass'] },
] };

test('saved run summaries include a partial count only when the represented runs have partial criteria', () => {
  const only = buildReportHtml([{ label: 'complete', ledger: complete }]);
  assert.doesNotMatch(only, /<th scope="col">Partial<\/th>/);
  const latest = buildReportHtml([{ label: 'complete', ledger: complete }, { label: 'partial', ledger: partial }]);
  assert.equal(latest.match(/<th scope="col">Partial<\/th>/g)?.length, 2);
  assert.equal(latest.match(/<td class="partial">1<\/td>/g)?.length, 2);
  const recovered = buildReportHtml([{ label: 'partial', ledger: partial }, { label: 'complete', ledger: complete }]);
  assert.equal(recovered.match(/<th scope="col">Partial<\/th>/g)?.length, 1);
  assert.equal(recovered.match(/<td class="partial">1<\/td>/g)?.length, 1);
});

test('saved run summaries expose wrong-build verdict counts only for represented runs', () => {
  const proof = parseProof('## #77 Palette\n- [ ] {#color} Trim color token\n- [ ] {#width} Measure token width\n');
  const outcomes = [
    { title: 'trim [okproof:77.color]', status: 'passed' as const, assertions: 2 },
    { title: 'width [okproof:77.width]', status: 'passed' as const, assertions: 2 },
  ];
  const expected = 'a'.repeat(40);
  const ledger = (commit: string) => buildLedger(proof, outcomes, {
    run: { build: checkBuild({ commits: [expected] }, { commit, source: 'results' }) },
  });
  const bad = ledger('b'.repeat(40)), good = ledger(expected);
  assert.deepEqual(bad.entries.map(e => e.verdict), ['wrong-build', 'wrong-build']);
  assert.equal(bad.proven, false);
  assert.deepEqual(good.entries.map(e => e.verdict), ['met', 'met']);
  assert.equal(good.proven, true);
  const before = JSON.stringify([bad, good]);
  const table = (html: string, caption: string): string => {
    const start = html.indexOf('<caption>' + caption + '</caption>');
    assert.ok(start >= 0, caption);
    return html.slice(start, html.indexOf('</table>', start));
  };
  const counts = (html: string) => [...html.matchAll(/<td class="wrong-build">(\d+)<\/td>/g)].map(match => Number(match[1]));
  const recovered = buildReportHtml([{ label: 'bad', ledger: bad }, { label: 'good', ledger: good }]);
  const history = table(recovered, 'Run history for issue #77');
  const latest = table(recovered, 'Latest supplied run for issue #77');
  assert.match(history, /<th scope="col">Wrong build<\/th>/);
  assert.deepEqual(counts(history), [2, 0]);
  assert.doesNotMatch(latest, /<th scope="col">Wrong build<\/th>/);
  assert.deepEqual(counts(latest), []);
  const badOnly = table(buildReportHtml([{ label: 'bad', ledger: bad }]), 'Latest supplied run for issue #77');
  assert.match(badOnly, /<th scope="col">Wrong build<\/th>/);
  assert.deepEqual(counts(badOnly), [2]);
  const goodOnly = table(buildReportHtml([{ label: 'good', ledger: good }]), 'Latest supplied run for issue #77');
  assert.doesNotMatch(goodOnly, /<th scope="col">Wrong build<\/th>/);
  assert.deepEqual(counts(goodOnly), []);
  assert.equal(JSON.stringify([bad, good]), before);
});

test('partial attention asks for complete results before adding tests and retains other recorded actions', () => {
  const html = buildReportHtml([{ label: 'partial', ledger: partial }]);
  assert.match(html, /Next: Obtain complete results and rerun\./);
  assert.doesNotMatch(html, /Next: add a test whose title carries/);
  assert.match(html, /no test claimed this in a run that looks incomplete/);
  assert.match(html, /Recorded incomplete-run advisory/);
  const other: Ledger = { ...complete, proven: false, entries: [
    { ...complete.entries[0]!, verdict: 'failed', gaps: ['run the skipped tagged test'] },
    { ...complete.entries[1]!, verdict: 'untested', gaps: ['add the tagged width test'] },
    { id: '77.shape', text: 'Select shape', verdict: 'unproven', tests: [], gaps: ['supply qualifying assertion evidence'] },
  ] };
  const before = JSON.stringify([partial, complete, other]);
  const ordinary = buildReportHtml([{ label: 'other', ledger: other }]);
  for (const gap of ['run the skipped tagged test', 'add the tagged width test', 'supply qualifying assertion evidence']) assert.ok(ordinary.includes('Next: ' + gap));
  assert.equal(JSON.stringify([partial, complete, other]), before);
});

test('native partial and recovered reports retain readable summary counts and rerun guidance', { skip, timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-partial-summary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined });
  const paths: string[] = [];
  const bytes: string[] = [];
  for (const state of ['complete', 'partial', 'recovered']) {
    const cwd = join(root, state);
    await mkdir(join(cwd, '.okproof'), { recursive: true });
    await writeFile(join(cwd, '.okproof/77.md'), '## #77 Palette\n- [ ] {#color} Trim color token\n- [ ] {#width} Measure width of the ordinary palette descriptor\n');
    const intro = "import {test} from 'node:test';import assert from 'node:assert/strict';";
    await writeFile(join(cwd, 'color.test.mjs'), intro + "test('trim color [okproof:77.color]',()=>assert.equal(' blue '.trim(),'blue'));test('extra trim [okproof:77.color]',()=>assert.equal('blue'.length,4));");
    await writeFile(join(cwd, 'width.test.mjs'), intro + "test('measure width [okproof:77.width]',()=>assert.equal('blue'.length,4));");
    const native = spawnSync(process.execPath, ['--test', '--test-reporter=junit', '--test-reporter-destination=results.xml', 'color.test.mjs', ...(state === 'partial' ? [] : ['width.test.mjs'])], { cwd, env, encoding: 'utf8' });
    assert.equal(native.status, 0, native.stderr);
    const ingest = spawnSync(process.execPath, [cli, 'ingest', 'results.xml', '--baseline', '3'], { cwd, env, encoding: 'utf8' });
    assert.equal(ingest.status, 0, ingest.stderr);
    const gate = spawnSync(process.execPath, [cli, 'gate', '--results', 'results.xml', '--require-issues', '77', '--baseline', '3'], { cwd, env, encoding: 'utf8' });
    assert.equal(gate.status, state === 'partial' ? 1 : 0, gate.stderr);
    const path = join(cwd, '.okproof/ledger-77.json');
    const raw = await readFile(path, 'utf8');
    const ledger: Ledger = JSON.parse(raw);
    assert.deepEqual(ledger.entries.map(e => e.verdict), ['met', state === 'partial' ? 'partial' : 'met']);
    paths.push(path); bytes.push(raw);
  }
  const browser = await Browser.launch();
  try {
    for (const count of [2, 3]) {
      const file = join(root, `report-${count}.html`);
      const report = spawnSync(process.execPath, [cli, 'report', '--out', file, ...paths.slice(0, count)], { cwd: root, env, encoding: 'utf8' });
      assert.equal(report.status, 0, report.stderr);
      for (const theme of ['light', 'dark'] as const) for (const width of [360, 1440]) {
        const page = await browser.newPage();
        try {
          await page.setViewport(width, 840);
          await browser.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, page.sessionId);
          await page.goto(pathToFileURL(file).href);
          const layout = await page.evaluate<{ width: number; scroll: number; latest: { headers: string[]; values: string[] }; history: { headers: string[]; values: string[] }; action: string; advisory: string; verdicts: string[] }>(`(() => {
            const table = name => {const t = document.querySelector('[aria-label="' + name + '"] table');const headers = [...t.tHead.rows[0].cells].map(c=>c.textContent);
              const index = headers.indexOf('Partial');return {headers,values:index<0?[]:[...t.tBodies[0].rows].map(r=>r.cells[index].textContent)};};
            const history = table('Run history for issue #77'), latest = table('Latest supplied run for issue #77');
            return {width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,latest,history,
              action:document.querySelector('.report-attention')?.innerText??'',advisory:document.querySelector('.run-advisories').innerText,
              verdicts:[...document.querySelectorAll('[aria-label="Criteria for issue #77"] tbody tr')].map(r=>r.cells[2].textContent)};
          })()`);
          assert.ok(layout.scroll <= layout.width, 'no whole-page horizontal overflow');
          assert.deepEqual(layout.history.values, count === 2 ? ['0', '1'] : ['0', '1', '0']);
          assert.deepEqual(layout.latest.values, count === 2 ? ['1'] : []);
          assert.deepEqual(layout.verdicts, ['met', count === 2 ? 'partial' : 'met']);
          const colors = await page.evaluate<{ partial: string[]; warn: string; status: string | null; metric: string | null }>(`(() => {
            const color = selector => { const el = document.querySelector(selector); return el ? getComputedStyle(el).color : null; };
            return {partial:[...document.querySelectorAll('td.partial')].map(e=>getComputedStyle(e).color),
              warn:color('[aria-label="Run history for issue #77"] td.unproven'),
              status:color('.report-status.partial'),metric:color('.report-counts .partial')};
          })()`);
          assert.ok(colors.partial.length > 0);
          assert.ok(colors.partial.every(color => color === colors.warn), 'partial table cells use the established warning color');
          if (count === 2) {
            assert.equal(colors.status, colors.warn);
            assert.equal(colors.metric, colors.warn);
          }
          assert.match(layout.advisory, /2 testcases is fewer than the baseline of 3/);
          if (count === 2) {
            assert.match(layout.action, /Next: Obtain complete results and rerun\./);
            assert.doesNotMatch(layout.action, /Next: add a test/);
          } else assert.equal(layout.action, '');
          await page.press('Tab'); await page.press('Tab');
          assert.equal(await page.evaluate('document.activeElement.getAttribute("href")'), '#criteria-1');
          await page.press('Enter'); await page.press('Tab');
          assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-label")'), 'Criteria for issue #77');
          assert.equal(await page.evaluate('getComputedStyle(document.activeElement).outlineStyle'), 'solid');
        } finally { await page.close(); }
      }
    }
  } finally { await browser.close(); }
  for (let i = 0; i < paths.length; i++) assert.equal(await readFile(paths[i]!, 'utf8'), bytes[i]);
});
