import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLedger } from '../src/ledger.js';
import { parseProof } from '../src/proof.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, [cli,'export',...args], { encoding: 'utf8' });
test('export requires explicit option values and rejects requirement-key outside Xray', async t => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-export-options-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, 'ledger-37.json');
  const output = join(root, 'existing-export.json');
  await writeFile(input, JSON.stringify(buildLedger(parseProof('## #37 Numeric sequence\n- [ ] {#sum} The sequence sums to six.\n'), [{ title: 'sequence sum [okproof:37.sum]', status: 'passed', assertions: 1 }])));
  await writeFile(output, 'prior export\n');
  const cases: { args: string[]; message: RegExp }[] = [
    { args: ['--format','csv',input,'--out'], message: /--out.*value/i },
    { args: ['--format','stats',input,'--out',''], message: /--out.*value/i },
    { args: ['--format','xray',input,'--out','--preview'], message: /--out.*value/i },
    { args: ['--format','metadata',input,'--out'], message: /--out.*value/i },
    { args: ['--format','xray',input,'--requirement-key'], message: /--requirement-key.*value/i },
    { args: ['--format','xray',input,'--requirement-key',''], message: /--requirement-key.*value/i },
    { args: ['--format','xray',input,'--requirement-key','--out',output], message: /--requirement-key.*value/i },
    { args: ['--format','csv',input,'--requirement-key','DEMO-{issue}','--out',output], message: /--requirement-key.*Xray/i },
    { args: ['--format','stats',input,'--requirement-key','DEMO-{issue}'], message: /--requirement-key.*Xray/i },
    { args: ['--format','metadata',input,'--requirement-key','DEMO-{issue}'], message: /--requirement-key.*Xray/i },
    { args: ['--format','csv','absent-ledger.json','--out'], message: /--out.*value/i },
  ];
  for (const { args, message } of cases) {
    const result = run(...args);
    assert.equal(result.status, 2, args.join(' '));
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
    assert.equal(await readFile(output, 'utf8'), 'prior export\n');
  }
  const stdout = run('--format','csv',input);
  assert.equal(stdout.status, 0, stdout.stderr);
  assert.match(stdout.stdout, /37\.sum/);
  const file = run('--format','csv','--out',output,input);
  assert.equal(file.status, 0, file.stderr);
  assert.equal(file.stdout, '');
  assert.equal(await readFile(output, 'utf8'), stdout.stdout);
  const xray = run('--format','xray','--requirement-key','DEMO-{issue}',input);
  assert.equal(xray.status, 0, xray.stderr);
  assert.deepEqual(JSON.parse(xray.stdout).tests[0].testInfo.requirementKeys, ['DEMO-37']);
  const preview = run('--format','metadata','--preview');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout,/Included:/);
});
