import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';
import { readRuns, buildReportHtml } from '../src/report.js';
import { readPageRuns, buildProofPage } from '../src/proof-page.js';
import { ledgerSourceLabels } from '../src/ledger-source-labels.js';

function ledger(issue: string, status: 'passed' | 'failed') {
  return buildLedger(parseProof(`## #${issue} Numeric sequence\n- [ ] {#sum} The sequence sums to six.\n`), [{ title: `sequence sum [okproof:${issue}.sum]`, status, assertions: 1 }]);
}

test('identical artifact leaf names stay distinct in stats and history across input order', async t => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-labels-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const a = join(root, 'alpha', 'artifacts');
  const b = join(root, 'beta', 'artifacts');
  const c = join(root, 'gamma');
  for (const d of [a,b,c]) await mkdir(d, { recursive: true });
  const textA = JSON.stringify(ledger('37','passed'));
  const textB = JSON.stringify(ledger('37','failed'));
  await writeFile(join(a,'ledger-37.json'), textA);
  await writeFile(join(b,'ledger-37.json'), textB);
  await writeFile(join(a,'ledger-38.json'), JSON.stringify(ledger('38','passed')));
  await writeFile(join(c,'ledger-37.json'), textB);
  const inputs = [a,b];
  const expected = ['alpha/artifacts/ledger-37.json','alpha/artifacts/ledger-38.json','beta/artifacts/ledger-37.json'];
  const runs = await readRuns(inputs);
  assert.deepEqual(runs.map(r=>r.label), expected);
  const reversed = await readRuns([b,a]);
  assert.deepEqual(reversed.map(r=>r.label), [expected[2],expected[0],expected[1]]);
  const page = await readPageRuns(inputs);
  assert.deepEqual(page.map(r=>r.label), expected);
  assert.equal(page[0].sha256, createHash('sha256').update(textA).digest('hex'));
  assert.equal(page[2].sha256, createHash('sha256').update(textB).digest('hex'));
  const html = buildProofPage(page);
  assert.match(html,/alpha\/artifacts\/ledger-37\.json/);
  assert.match(html,/beta\/artifacts\/ledger-37\.json/);
  assert.match(html,/<td class="met">met<\/td><td class="failed">failed<\/td>/);
  assert.ok(!html.includes(root),'no unnecessary absolute prefix');
  assert.match(buildReportHtml(runs),/beta\/artifacts\/ledger-37\.json/);
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const stats = (...paths: string[]) => {
    const r=spawnSync(process.execPath,[cli,'export','--format','stats',...paths],{encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
    return JSON.parse(r.stdout).groups.map((g: {group:string;ledgers:number;rate:number})=>[g.group,g.ledgers,g.rate]);
  };
  assert.deepEqual(stats(a,b),[['alpha/artifacts',2,100],['beta/artifacts',1,0]]);
  assert.deepEqual(stats(a,c),[['artifacts',2,100],['gamma',1,0]]);
  const distinct = await readRuns([a,c]);
  assert.deepEqual(distinct.map(r=>r.label),['artifacts/ledger-37.json','artifacts/ledger-38.json','gamma/ledger-37.json']);
});

test('labels expand only as needed and normalize same-folder input aliases', () => {
  const one = join('alpha','branch','artifacts','ledger-1.json');
  const sameFolder = join(resolve('alpha','branch','artifacts'),'ledger-2.json');
  const two = join('beta','branch','artifacts','ledger-1.json');
  const distinct = join('gamma','ledger-1.json');
  const labels = ledgerSourceLabels([one,sameFolder,two,distinct,'ledger-3.json']);
  assert.deepEqual(labels,[
    'alpha/branch/artifacts/ledger-1.json',
    'alpha/branch/artifacts/ledger-2.json',
    'beta/branch/artifacts/ledger-1.json',
    'gamma/ledger-1.json',
    'ledger-3.json',
  ]);
  assert.deepEqual(ledgerSourceLabels([two,one]),[labels[2],labels[0]]);
});
