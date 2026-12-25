import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { Browser, findChrome } from '../src/driver/index.js';
import { type Ledger } from '../src/ledger.js';
import { buildReportHtml } from '../src/report.js';

const skip = !findChrome() ? 'no Chrome found' : typeof globalThis.WebSocket !== 'function' ? 'needs Node 22' : false;

test('saved report shows recorded per-criterion assertion origin without disrupting responsive keyboard navigation', { skip, timeout: 60000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'okproof-report-origin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const long = 'NamedPaletteToken'.repeat(10);
  const ledger: Ledger = { issue:'77', title:'Palette', proven:true, entries:[
    {id:'77.color',text:'Select color',verdict:'met',level:2,required:2,tests:[{title:'color',status:'passed',assertions:2}]},
    {id:'77.shape',text:'Preserve shape',verdict:'met',level:2,required:2,tests:[{title:'shape',status:'passed'}]},
    {id:'77.trim',text:'Trim token',verdict:'met',level:2,required:2,tests:[{title:long,status:'passed',assertions:1,assertionsFrom:'lint'}]},
    {id:'77.manual',text:'Inspect palette',verdict:'met',level:2,required:2,tests:[],manual:{tester:'fixture',date:'2026-12-23',result:'pass',signed:true}},
  ] };
  const before = JSON.stringify(ledger);
  const file = join(dir, 'report.html');
  await writeFile(file, buildReportHtml([{ label: 'receipt', ledger }]));
  const browser = await Browser.launch();
  try {
    for (const theme of ['light','dark'] as const) for (const width of [360,768,1440]) {
      const page = await browser.newPage();
      try {
        await page.setViewport(width,840);
        await browser.cdp.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]},page.sessionId);
        await page.goto(pathToFileURL(file).href);
        const layout = await page.evaluate<{ width:number; scroll:number; rows:Array<{id:string;verdict:string;level:string;labels:string;visible:boolean;gap:number}> }>(`(() => {
          const rows = [...document.querySelectorAll('[aria-label="Criteria for issue #77"] tbody tr')];
          return { width:document.documentElement.clientWidth, scroll:document.documentElement.scrollWidth, rows:rows.map(r=>{
            const label=r.querySelector('.report-assertion-origin');
            const previous=label?.previousElementSibling;
            const range=document.createRange();
            if(label)range.selectNodeContents(label);
            const gap=label&&previous?range.getBoundingClientRect().top-previous.getBoundingClientRect().bottom:0;
            return {id:r.cells[0].textContent,verdict:r.cells[2].textContent,level:r.cells[3].textContent,labels:label?.innerText??'',visible:!!label&&label.getBoundingClientRect().height>0,gap};
          })};
        })()`);
        assert.ok(layout.scroll <= layout.width, 'whole-page horizontal overflow');
        assert.deepEqual(layout.rows.map(r=>[r.id,r.verdict,r.level,r.labels,r.visible]), [
          ['77.color','met','E2 (needs E2)','1 test(s): assertion count recorded (origin unspecified)',true],
          ['77.shape','met','E2 (needs E2)','1 test(s): assertion count unknown',true],
          ['77.trim','met','E2 (needs E2)','1 test(s): source lint (runner count unknown)',true],
          ['77.manual','met','E2 (needs E2)','manual record (signed; pass)',true],
        ]);
        assert.ok(layout.rows.every(r=>r.gap>=4), 'assertion origin visibly separated from preceding test status');
        await page.press('Tab');
        await page.press('Tab');
        assert.equal(await page.evaluate('document.activeElement.getAttribute("href")'),'#criteria-1');
        await page.press('Enter');
        assert.equal(await page.evaluate('document.activeElement.id'),'criteria-1');
        await page.press('Tab');
        assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-label")'),'Criteria for issue #77');
        assert.equal(await page.evaluate('getComputedStyle(document.activeElement).outlineStyle'),'solid');
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
  assert.equal(JSON.stringify(ledger),before);
});
