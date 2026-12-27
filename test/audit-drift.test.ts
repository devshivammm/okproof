// `okproof check --issue-body <file>` compares the proof file's
// criteria with the checkboxes in an issue body. No network.
import { cleanEnv } from './helpers/clean-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProof, compareToIssueBody } from '../src/proof.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const PROOF = '## #7 Demo\n- [ ] First thing works\n- [ ] Second thing works\n';

async function run(body: string, extra: string[] = [], proofs: Record<string, string> = { '7.md': PROOF }) {
  const root = await mkdtemp(join(tmpdir(), 'okproof-drift-'));
  try {
    const dir = join(root, '.okproof');
    await mkdir(dir);
    for (const [name, text] of Object.entries(proofs)) await writeFile(join(dir, name), text);
    const file = join(root, 'issue.md');
    await writeFile(file, body);
    const r = spawnSync(process.execPath, [cli, 'check', dir, '--issue-body', file, ...extra], { encoding: 'utf8', env: cleanEnv() });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('matching checkboxes pass, ticked or not, in any order, with other text around them', async () => {
  const r = await run('Intro text\n\n- [x] Second thing works\n* [ ] First thing works\n\nFooter');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /matches the issue body/);
});

test('a criterion added to the issue but not the proof file fails', async () => {
  const r = await run('- [ ] First thing works\n- [ ] Second thing works\n- [ ] Third thing works');
  assert.equal(r.status, 1);
  assert.match(r.out, /missing from the proof file: Third thing works/);
});

test('a criterion removed from the issue but still in the proof file fails', async () => {
  const r = await run('- [ ] First thing works');
  assert.equal(r.status, 1);
  assert.match(r.out, /missing from the issue: Second thing works/);
});

test('an edited criterion shows as one removed and one added', async () => {
  const r = await run('- [ ] First thing works\n- [ ] Second thing works for admins only');
  assert.equal(r.status, 1);
  assert.match(r.out, /Second thing works for admins only/);
  assert.match(r.out, /missing from the issue: Second thing works/);
});

test('an issue body with no checkboxes fails', async () => {
  const r = await run('Just prose.');
  assert.equal(r.status, 1);
});

test('several proof files need --issue to pick one', async () => {
  const proofs = { '7.md': PROOF, '8.md': '## #8 Other\n- [ ] Other thing\n' };
  assert.equal((await run('- [ ] Other thing', [], proofs)).status, 2);
  assert.equal((await run('- [ ] Other thing', ['--issue', '8'], proofs)).status, 0);
  assert.equal((await run('- [ ] Other thing', ['--issue', '9'], proofs)).status, 2);
});

test('compareToIssueBody collapses whitespace', () => {
  const d = compareToIssueBody(parseProof(PROOF), '-   [ ]   First   thing works\n- [ ] Second thing works');
  assert.deepEqual(d, { onlyInIssue: [], onlyInProof: [] });
});

test('drift membership preserves duplicate unmatched items, order, case and Unicode', () => {
  const proof = parseProof('## #7 Demo\n- [ ] shared item\n- [ ] Café\n- [ ] Ω\n- [ ] Ω\n');
  const input = ['new', 'shared item', 'café', 'new', '雪'];
  assert.deepEqual(compareToIssueBody(proof, '', () => input), {
    onlyInIssue: ['new', 'café', 'new', '雪'],
    onlyInProof: ['Café', 'Ω', 'Ω'],
  });
});

test('indexed comparison agrees with the original membership contract for varied lists', () => {
  let state = 0x2468ace;
  const random = (n: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state % n; };
  const words = ['Alpha', 'alpha', 'beta', 'two  words', 'two words', '雪', 'Ω', 'é', 'e\u0301'];
  for (let n = 0; n < 500; n++) {
    const proof = parseProof('## #7 Demo\n' + Array.from({ length: random(16) + 1 }, () => '- [ ] ' + words[random(words.length)]).join('\n'));
    const issue = Array.from({ length: random(16) }, () => words[random(words.length)]!);
    const mine = proof.criteria.map(c => c.text.replace(/\s+/g, ' '));
    assert.deepEqual(compareToIssueBody(proof, '', () => issue), {
      onlyInIssue: issue.filter(t => !mine.includes(t)),
      onlyInProof: mine.filter(t => !issue.includes(t)),
    });
  }
});
