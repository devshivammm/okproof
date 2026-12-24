// Mutation mode of `okproof revert-check --mutate`: the pure mutators, then the
// whole command in a throwaway git repo with a fake text-containment test runner.
import { cleanEnv } from './helpers/clean-env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addedLineNumbers, applyMutant, codeMask, langOf, mutantsFor, mutateLine, selectMutants } from '../src/mutate.js';
import { mutateFindings } from '../src/mutate-findings.js';
import { parseProof } from '../src/proof.js';
import { criteriaHash } from '../src/verify/ledger.js';
import { gitAvailable } from '../src/worktree.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const skip = gitAvailable() ? false : 'git is not installed';
const texts = (line: string, lang: 'js' | 'py' = 'js') => mutateLine(line, lang).map((m) => m.text);

test('mutateLine: comparisons, booleans, arithmetic and returns', () => {
  assert.deepEqual(texts('if (a === b) {'), ['if (a !== b) {']);
  assert.deepEqual(texts('if (a >= 18) {'), ['if (a < 18) {']);
  assert.deepEqual(texts('const ok = x > y;'), ['const ok = x <= y;']);
  assert.deepEqual(texts('const f = true;'), ['const f = false;']);
  assert.deepEqual(texts('const t = a + b;'), ['const t = a - b;']);
  assert.deepEqual(texts('  return total;'), ['  return undefined;', '  return null;', '  return 0;', "  return '';"]);
  assert.deepEqual(texts('    return x', 'py'), ['    return None', '    return 0', "    return ''"]);
  assert.deepEqual(texts('if x == True:', 'py'), ['if x != True:', 'if x == False:']);
});

test('mutateLine leaves strings, comments, arrows, generics, increments and multi-line returns alone', () => {
  assert.deepEqual(texts("const s = 'a === b and true + 1';"), []);
  assert.deepEqual(texts('const x = 1; // a === b'), []);
  assert.deepEqual(texts('const f = (a) => a;'), []);
  assert.deepEqual(texts('const m: Map<string, number> = new Map();'), []);
  assert.deepEqual(texts('i++; j += 2; k = -k;'), []);
  assert.deepEqual(texts('  return foo('), []);
  assert.deepEqual(texts('  return a +'), []);
  assert.deepEqual(texts("import { a } from './b';"), []);
  assert.deepEqual(texts('x'.repeat(500) + ' === y'), []);
  assert.deepEqual(codeMask("a 'b' c", 'js'), [true, true, false, false, false, true, true]);
});

test('addedLineNumbers reads -U0 hunks', () => {
  const diff = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -3,1 +3,2 @@', '-old', '+new1', '+new2', '@@ -9 +10 @@', '-z', '+y', ''].join('\n');
  assert.deepEqual([...addedLineNumbers(diff)], [3, 4, 10]);
  assert.deepEqual([...addedLineNumbers('')], []);
});

test('mutantsFor only touches the given lines, keeps CRLF, and applyMutant changes one line', () => {
  const src = 'const a = x + y;\r\nconst b = x + y;\r\nconst c = x + y;\r\n';
  const ms = mutantsFor('s.ts', src, new Set([2]), 'js');
  assert.equal(ms.length, 1);
  assert.equal(ms[0]!.id, 's.ts:2:arith:1');
  assert.equal(applyMutant(src, ms[0]!), 'const a = x + y;\r\nconst b = x - y;\r\nconst c = x + y;\r\n');
  assert.equal(langOf('a/b.TSX'), 'js');
  assert.equal(langOf('a/b.py'), 'py');
  assert.equal(langOf('a/b.go'), undefined);
});

test('selectMutants is deterministic and evenly spread', () => {
  const all = Array.from({ length: 10 }, (_, i) => i);
  assert.deepEqual(selectMutants(all, 20), all);
  assert.deepEqual(selectMutants(all, 5), [0, 2, 4, 6, 8]);
  assert.deepEqual(selectMutants(all, 5), selectMutants(all, 5));
});

test('mutateFindings: weakly-covered fails the gate unless allowed; stale hash is reported', async () => {
  const proof = parseProof('## #7 T\n- [ ] one\n- [ ] two\n');
  const dir = await mkdtemp(join(tmpdir(), 'okproof-mf-'));
  try {
    assert.deepEqual(await mutateFindings(dir, proof), []);
    const body = (hash: string, allowed = false) =>
      JSON.stringify({ criteriaHash: hash, criteria: [{ id: '7.1', status: 'weakly-covered', allowed, survived: 2 }, { id: '7.2', status: 'strong', allowed: false, survived: 0 }] });
    await writeFile(join(dir, 'mutate-7.json'), body(criteriaHash(proof)));
    const f = await mutateFindings(dir, proof);
    assert.equal(f.length, 1);
    assert.equal(f[0]!.id, '7.1');
    assert.match(f[0]!.message, /WEAKLY COVERED: 2 mutants/);
    assert.deepEqual(await mutateFindings(dir, proof, true), []);
    await writeFile(join(dir, 'mutate-7.json'), body(criteriaHash(proof), true));
    assert.deepEqual(await mutateFindings(dir, proof), []);
    await writeFile(join(dir, 'mutate-7.json'), body('0'.repeat(64)));
    assert.match((await mutateFindings(dir, proof))[0]!.message, /stale/);
    await writeFile(join(dir, 'mutate-7.json'), '{nope');
    assert.match((await mutateFindings(dir, proof))[0]!.message, /not valid JSON/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------- end to end

const RUNNER = `
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const cases = JSON.parse(readFileSync('test/cases.json', 'utf8'));
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const rows = cases.map((c) => {
  const ok = existsSync(c.file) && readFileSync(c.file, 'utf8').includes(c.expect);
  return '<testcase name="' + esc(c.name) + '">' + (ok ? '' : '<failure message="no"/>') + '</testcase>';
});
writeFileSync('results.xml', '<testsuite>' + rows.join('') + '</testsuite>');
`;

const ENV: NodeJS.ProcessEnv = cleanEnv({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' });
delete ENV.GITHUB_ACTIONS;
delete ENV.GITHUB_TOKEN;
delete ENV.GH_TOKEN;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', env: ENV });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

async function put(root: string, files: Record<string, string>): Promise<void> {
  for (const [p, text] of Object.entries(files)) {
    await mkdir(join(root, p, '..'), { recursive: true });
    await writeFile(join(root, p), text);
  }
}

const SOURCE = ['export function add(a, b) {', '  return a + b;', '}', 'export function isAdult(age) {', '  if (age >= 18) {', '    return true;', '  }', '  return false;', '}', ''].join('\n');

async function scenario() {
  const root = await mkdtemp(join(tmpdir(), 'okproof-mut-'));
  const runner = join(root, '..', `okproof-mut-runner-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
  await writeFile(runner, RUNNER);
  git(root, 'init', '-q');
  git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  await put(root, { 'README.md': 'x', '.gitignore': 'results.xml\n' });
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'checkout', '-q', '-b', 'feature');
  await put(root, {
    'src/calc.js': SOURCE,
    '.okproof/9.md': '## #9 Demo\n- [ ] add works\n- [ ] adult check exists\n- [ ] never true\n',
    'test/cases.json': JSON.stringify([
      // pins the add line exactly: every mutant of it is caught
      { name: 'add [okproof:9.1]', file: 'src/calc.js', expect: '  return a + b;' },
      // only checks the declaration: mutants of the body survive
      { name: 'adult [okproof:9.2]', file: 'src/calc.js', expect: 'export function isAdult(age) {' },
      { name: 'never [okproof:9.3]', file: 'src/calc.js', expect: 'nope' },
    ]),
  });
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'head');
  const command = `node "${runner.replace(/\\/g, '/')}"`;
  return { root, runner, command };
}

const okproof = (cwd: string, args: string[]) => {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd, env: ENV, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

test('revert-check --mutate: caught mutants are strong, survivors are weakly-covered, the repo is untouched', { skip }, async () => {
  const r = await scenario();
  try {
    const before = { status: git(r.root, 'status', '--porcelain'), head: git(r.root, 'rev-parse', 'HEAD'), wt: git(r.root, 'worktree', 'list') };
    const args = ['revert-check', '--mutate', '--base', 'main', '--test', r.command, '--results', 'results.xml', '.okproof'];
    const res = okproof(r.root, args);
    assert.equal(res.status, 1, res.out);
    const file = JSON.parse(await readFile(join(r.root, '.okproof', 'mutate-9.json'), 'utf8'));
    const by = Object.fromEntries(file.criteria.map((c: { id: string; status: string }) => [c.id, c.status]));
    assert.deepEqual(by, { '9.1': 'strong', '9.2': 'weakly-covered', '9.3': 'failing' });
    const c1 = file.criteria[0];
    assert.ok(c1.killed >= 4, JSON.stringify(c1));
    assert.equal(c1.survived, 0);
    const c2 = file.criteria[1];
    assert.ok(c2.survived >= 3 && c2.survivors.every((id: string) => id.startsWith('src/calc.js:')));
    assert.ok(file.mutants.some((m: { status: string }) => m.status === 'survived'));
    assert.match(file.criteriaHash, /^[0-9a-f]{64}$/);
    // Nothing in the caller's repository changed; the worktree is gone; the source is intact.
    assert.equal(git(r.root, 'rev-parse', 'HEAD'), before.head);
    assert.equal(git(r.root, 'worktree', 'list'), before.wt);
    assert.equal(git(r.root, 'status', '--porcelain').replace('?? .okproof/mutate-9.json\n', ''), before.status.replace('?? .okproof/mutate-9.json\n', ''));
    assert.equal(await readFile(join(r.root, 'src', 'calc.js'), 'utf8'), SOURCE);

    // The gate fails on the weak criterion, and --allow-survivors lets it through the mutation check.
    const ran = spawnSync(r.command, { cwd: r.root, shell: true, env: ENV });
    assert.equal(ran.status, 0);
    const gate = okproof(r.root, ['gate', '.okproof', '--results', 'results.xml']);
    assert.match(gate.out, /WEAKLY COVERED/);
    const allowed = okproof(r.root, ['gate', '.okproof', '--results', 'results.xml', '--allow-survivors']);
    assert.doesNotMatch(allowed.out, /WEAKLY COVERED/);

    // --allow-survivors on the command itself records the acceptance and exits 0 for the weak one.
    const second = okproof(r.root, [...args.slice(0, -1), '--allow-survivors', '.okproof']);
    assert.equal(second.status, 0, second.out);
    // --max-mutants caps the runs.
    const capped = okproof(r.root, [...args.slice(0, -1), '--max-mutants', '2', '--allow-survivors', '.okproof']);
    assert.equal(capped.status, 0, capped.out);
    assert.equal(JSON.parse(await readFile(join(r.root, '.okproof', 'mutate-9.json'), 'utf8')).mutants.length, 2);
  } finally {
    await rm(r.root, { recursive: true, force: true });
    await rm(r.runner, { force: true });
  }
});

test('native mutation reporting distinguishes criterion-attributed kills from suite survivors', { skip, timeout: 120_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'okproof-mut-native-'));
  const source = 'export function sumPair(left, right) {\n  return left + right;\n}\n';
  try {
    git(root, 'init', '-q');
    git(root, 'symbolic-ref', 'HEAD', 'refs/heads/main');
    await put(root, { 'src/sum.mjs': source.replace('left + right', 'left - right'), '.gitignore': 'results.xml\n' });
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'base');
    git(root, 'checkout', '-q', '-b', 'feature');
    await put(root, {
      'src/sum.mjs': source,
      '.okproof/81.md': '## #81 Numeric pair\n- [ ] {#exact} Return the expected sum\n- [ ] {#type} Return a number\n',
      'test/sum.test.mjs': "import {test} from 'node:test'; import assert from 'node:assert/strict'; import {sumPair} from '../src/sum.mjs';\ntest('exact sum [okproof:81.exact]',()=>assert.equal(sumPair(4,2),6));\ntest('numeric result [okproof:81.type]',()=>assert.equal(typeof sumPair(4,2),'number'));\n",
    });
    git(root,'add','-A');
    git(root,'commit','-qm','feature');
    const before = git(root,'rev-parse','HEAD');
    const env = { ...ENV };
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, [cli, 'revert-check', '--mutate', '--base', 'main', '--test', 'node --test --test-reporter=junit test/sum.test.mjs > results.xml', '--results', 'results.xml'], { cwd: root, env, encoding:'utf8' });
    const res = { status: child.status, out: child.stdout + child.stderr };
    assert.equal(res.status, 0, res.out);
    const result = JSON.parse(await readFile(join(root,'.okproof/mutate-81.json'),'utf8'));
    assert.equal(result.mutantsFound,5);
    assert.equal(result.mutants.length,5,res.out);
    assert.ok(result.mutants.every((m: {status: string}) => m.status==='killed'));
    assert.deepEqual(result.criteria.map((c: {id:string,status:string,killed:number,survived:number})=>[c.id,c.status,c.killed,c.survived]),[
      ['81.exact','strong',5,0],['81.type','strong',3,0],
    ]);
    assert.match(res.out,/81\.exact  strong \(suite-relative estimate\)  criterion-attributed kills 5, suite survivors in estimated region 0/);
    assert.match(res.out,/81\.type  strong \(suite-relative estimate\)  criterion-attributed kills 3, suite survivors in estimated region 0/);
    assert.match(res.out,/baseline-passing tagged criteria in the selected suite/);
    assert.match(res.out,/Untagged failures alone are not independently credited as kills/);
    assert.match(res.out,/not a measure of full criterion strength/);
    assert.equal(git(root,'rev-parse','HEAD'),before);
    assert.equal(await readFile(join(root,'src/sum.mjs'),'utf8'),source);
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});
