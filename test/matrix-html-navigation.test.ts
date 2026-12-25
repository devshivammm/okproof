import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { Browser, findChrome } from '../src/driver/index.js';
import { cleanEnv } from './helpers/clean-env.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const skip = !findChrome() ? 'no Chrome found' : typeof globalThis.WebSocket !== 'function' ? 'needs Node 22' : false;

test('native matrix HTML names each issue table and supports keyboard jumps even when issue IDs repeat', { skip, timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-matrix-navigation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.okproof'));
  await mkdir(join(root, 'other-proofs'));
  await writeFile(join(root, '.okproof/77.md'), '## #77 Primary palette\n- [ ] {#color} Select blue\n- [ ] {#width} Measure width\n');
  await writeFile(join(root, 'other-proofs/77.md'), '## #77 Secondary palette\n- [ ] {#shape} Select round shape\n- [ ] {#size} Measure size\n');
  const folder = 'ordinaryPaletteWorkflowArtifactVerificationTests';
  await mkdir(join(root, folder));
  const source = join(folder, 'neutralPaletteIntegrationChecks.test.mjs');
  await writeFile(join(root, source), "import {test}from'node:test';import assert from'node:assert/strict';test('color [okproof:77.color]',()=>assert.equal('blue','blue'));test('width [okproof:77.width]',()=>assert.equal('blue'.length,4));test('shape [okproof:77.shape]',()=>assert.equal('square','round'));\n");
  const env = cleanEnv({ NODE_TEST_CONTEXT: undefined, OKPROOF_NO_COMMENT: '1' });
  const native = spawnSync(process.execPath, ['--test', '--test-reporter=junit', '--test-reporter-destination=results.xml', source], { cwd: root, env, encoding: 'utf8' });
  assert.equal(native.status, 1, native.stderr);
  const html = join(root, 'matrix.html');
  const matrix = spawnSync(process.execPath, [cli, 'matrix', '--results', 'results.xml', '--dir', '.okproof', '--dir', 'other-proofs', '--html', html, '--json'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(matrix.status, 1, matrix.stderr);
  const doc = JSON.parse(matrix.stdout);
  const names = ['Criteria for issue #77 in .okproof', 'Criteria for issue #77 in other-proofs'];
  const ids = ['matrix-issue-1', 'matrix-issue-2'];
  const browser = await Browser.launch();
  try {
    for (const theme of ['light', 'dark'] as const) for (const width of [360, 1440]) {
      const page = await browser.newPage();
      try {
        await page.setViewport(width, 840);
        await browser.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }, page.sessionId);
        await page.goto(pathToFileURL(html).href);
        const layout = await page.evaluate<{ width: number; scroll: number; main: number; links: string[]; tables: Array<{ name: string; caption: string; header: string[]; ids: string[]; verdicts: string[] }> }>(`(() => {
          const tables = [...document.querySelectorAll('section table')].map(t => ({name:t.parentElement.getAttribute('aria-label'),caption:t.caption?.textContent,
            header:[...t.querySelectorAll('thead th[scope=col]')].map(c=>c.textContent),
            ids:[...t.querySelectorAll('tbody th[scope=row]')].map(c=>c.textContent),
            verdicts:[...t.tBodies[0].rows].map(r=>r.cells[2].textContent)}));
          return {width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,main:document.querySelectorAll('main').length,
            links:[...document.querySelectorAll('main > nav a')].map(a=>a.getAttribute('href')),tables};
        })()`);
        assert.equal(layout.main, 1, 'matrix has a main landmark');
        assert.deepEqual(layout.links, ids.map(id => '#' + id), 'repeated issue IDs have distinct keyboard jump targets');
        assert.ok(layout.scroll <= layout.width, 'tables do not widen the document');
        assert.deepEqual(layout.tables.map(t => [t.name, t.caption]), names.map(name => [name, name]));
        assert.deepEqual(layout.tables.map(t => t.header), names.map(() => ['Criterion', 'Text', 'Verdict', 'Level', 'Claiming tests']));
        assert.deepEqual(layout.tables.map(t => t.ids), doc.issues.map((i: {criteria: Array<{id:string}>})=>i.criteria.map(c=>c.id)));
        assert.deepEqual(layout.tables.map(t => t.verdicts), doc.issues.map((i: {criteria: Array<{verdict:string}>})=>i.criteria.map(c=>c.verdict)));
        const ax = await browser.cdp.send<{nodes:Array<{ignored?:boolean;role?:{value?:string};name?:{value?:string}}>}>('Accessibility.getFullAXTree', {}, page.sessionId);
        const named = (role: string) => ax.nodes.filter(n=>!n.ignored&&n.role?.value===role).map(n=>n.name?.value);
        assert.equal(named('main').length, 1);
        assert.ok(named('navigation').includes('On this page'));
        for (const name of names) { assert.ok(named('region').includes(name)); assert.ok(named('table').includes(name)); }
        for (const id of ['77.color','77.width','77.shape','77.size']) assert.ok(named('rowheader').includes(id));

        // Check each link independently, without relying on browser auto-focus of overflowing containers.
        for (let i = 0; i < names.length; i++) {
          await page.goto(pathToFileURL(html).href);
          for (let tab = 0; tab <= i; tab++) await page.press('Tab');
          assert.equal(await page.evaluate('document.activeElement.getAttribute("href")'), '#' + ids[i]);
          await page.press('Enter');
          assert.equal(await page.evaluate('document.activeElement.id'), ids[i]);
          await page.press('Tab');
          assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-label")'), names[i]);
          assert.equal(await page.evaluate('getComputedStyle(document.activeElement).outlineStyle'), 'solid');
          assert.equal(await page.evaluate('document.activeElement.getAttribute("tabindex")'), '0');
          if (width === 360) {
            assert.ok(await page.evaluate('document.activeElement.scrollWidth > document.activeElement.clientWidth'), 'wide test path scrolls locally');
            const before = await page.evaluate<number>('document.activeElement.scrollLeft');
            for (let step = 0; step < 5; step++) await page.press('ArrowRight');
            await new Promise(resolve => setTimeout(resolve, 350));
            assert.ok(await page.evaluate<number>('document.activeElement.scrollLeft') > before, 'keyboard scrolls the named region');
          }
        }
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});
