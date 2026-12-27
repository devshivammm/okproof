import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rename, rm, chmod, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const cwd = await mkdtemp(join(tmpdir(), 'okproof-plan-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const dir of ['src', 'test', '.okproof']) await mkdir(join(cwd, dir));
  await writeFile(join(cwd, '.okproof/1.md'), '## #1 Counter\n- [ ] Counter advances\n- [ ] Counter resets\n');
  await writeFile(join(cwd, 'src/advance.js'), 'export const advance = n => n+1;\n');
  await writeFile(join(cwd, 'src/reset.js'), 'export const reset = () => 0;\n');
  await writeFile(join(cwd, 'src/shared.js'), 'export const seed = 0;\n');
  await writeFile(join(cwd, 'test/counter.test.js'), "test('advances [okproof:1.1]', () => { expect(advance(1)).toBe(2); });\ntest('resets [okproof:1.2]', () => { expect(reset()).toBe(0); });\n");
  await writeFile(join(cwd, 'links.json'), JSON.stringify({schemaVersion:1, links:[{path:'src/advance.js',criteria:['1.1']},{path:'src/reset.js',criteria:['1.2']},{path:'src/shared.js',shared:true}]}));
  git(cwd, 'init', '-q'); git(cwd, 'config', 'user.name', 'Fixture'); git(cwd, 'config', 'user.email', 'fixture@example.invalid');
  git(cwd, 'add', '.'); git(cwd, 'commit', '-qm', 'fixture');
  return cwd;
}
function plan(cwd: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [cli, 'test-plan', '--base', 'HEAD', '--links', 'links.json', '--json', ...args], {cwd, encoding:'utf8'});
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return JSON.parse(r.stdout);
}
test('direct working-tree change recommends only explicitly linked tagged tests; advisory only [okproof:174.1]', async t => {
  const cwd = await fixture(t);
  await writeFile(join(cwd, 'src/advance.js'), 'export const advance = n => n+2;\n');
  const r = plan(cwd);
  assert.equal(r.command, 'test-plan');
  assert.equal(r.advisory, true);
  assert.equal(r.mode, 'selected');
  assert.deepEqual(r.criteria, ['1.1']);
  assert.deepEqual(r.tests.map((x: {name:string;file:string;reasons:string[]})=>[x.name,x.file,x.reasons]), [['advances','test/counter.test.js',['src/advance.js']]]);
  assert.deepEqual(plan(cwd),r);
});
test('shared dependency change recommends the full suite [okproof:174.2]', async t => {
  const cwd = await fixture(t);
  await writeFile(join(cwd, 'src/shared.js'), 'export const seed = 1;\n');
  const r=plan(cwd);
  assert.equal(r.mode, 'full');
  assert.ok(r.reasons.some((x:{code:string})=>x.code==='shared-path'));
});
test('unmapped untracked change recommends the full suite [okproof:174.2]', async t => {
  const cwd = await fixture(t);
  await writeFile(join(cwd, 'src/new.js'), 'export const newValue = 1;\n');
  const r=plan(cwd);
  assert.equal(r.mode, 'full');
  assert.ok(r.reasons.some((x:{code:string})=>x.code==='unmapped-path'));
});
test('rename cannot silently leave behind a selected-only plan [okproof:174.3]', async t => {
  const cwd = await fixture(t);
  await rename(join(cwd,'src/advance.js'),join(cwd,'src/moved.js'));
  const r=plan(cwd);
  assert.equal(r.mode,'full');
  assert.ok(r.reasons.some((x:{code:string})=>x.code==='structural-change'));
});
test('ambiguous duplicate mapping cannot select a subset [okproof:174.2]', async t => {
  const cwd = await fixture(t);
  await writeFile(join(cwd,'links.json'),JSON.stringify({schemaVersion:1,links:[{path:'src/advance.js',criteria:['1.1']},{path:'src/advance.js',criteria:['1.2']}]}));
  git(cwd,'add','.'); git(cwd,'commit','-qm','ambiguous links in base');
  await writeFile(join(cwd, 'src/advance.js'), 'export const advance = n => n+2;\n');
  const r=plan(cwd);
  assert.equal(r.mode,'full');
  assert.ok(r.reasons.some((x:{code:string})=>x.code==='ambiguous-link'));
});
test('known criterion without a tagged leaf test recommends full suite', async t => {
  const cwd = await fixture(t);
  await writeFile(join(cwd,'test/counter.test.js'), "test('resets [okproof:1.2]', () => { expect(reset()).toBe(0); });\n");
  git(cwd,'add','.'); git(cwd,'commit','-qm','remove tagged test');
  await writeFile(join(cwd,'src/advance.js'),'export const advance = n => n+2;\n');
  const r=plan(cwd);
  assert.equal(r.mode,'full');
  assert.ok(r.reasons.some((x:{code:string;criterion:string})=>x.code==='no-tagged-test'&&x.criterion==='1.1'));
});
test('stale link to a non-existent criterion cannot select a subset', async t => {
  const cwd = await fixture(t);
  await writeFile(join(cwd,'links.json'),JSON.stringify({schemaVersion:1,links:[{path:'src/advance.js',criteria:['1.999']}]}));
  git(cwd,'add','.'); git(cwd,'commit','-qm','stale link');
  await writeFile(join(cwd,'src/advance.js'),'export const advance = n => n+2;\n');
  const r=plan(cwd);
  assert.equal(r.mode,'full');
  assert.ok(r.reasons.some((x:{code:string;criterion:string})=>x.code==='unknown-criterion'&&x.criterion==='1.999'));
});
test('unreadable or duplicate proof inventory cannot become a selected plan', async t => {
  const cwd = await fixture(t);
  await writeFile(join(cwd,'.okproof/duplicate.md'),'## #1 Duplicate\n- [ ] Another rule\n');
  git(cwd,'add','.'); git(cwd,'commit','-qm','duplicate proof');
  await writeFile(join(cwd,'src/advance.js'),'export const advance = n => n+2;\n');
  const r=plan(cwd);
  assert.equal(r.mode,'full');
  assert.ok(r.reasons.some((x:{code:string})=>x.code==='proof-inventory-incomplete'));
});
test('a changed mapping cannot exclude tests during the same change',async t=>{
  const cwd=await fixture(t);
  await writeFile(join(cwd,'links.json'), JSON.stringify({schemaVersion:1,links:[{path:'links.json',criteria:['1.2']},{path:'src/advance.js',criteria:['1.2']}]}));
  await writeFile(join(cwd,'src/advance.js'),'export const advance = n => n+2;\n');
  const r=plan(cwd);
  assert.equal(r.mode,'full');
  assert.ok(r.reasons.some((x:{code:string})=>x.code==='links-changed'));
});
test('invalid link path escapes and unknown flags are usage errors',async t=>{
  const cwd=await fixture(t);
  for(const args of [['--links','../links.json'],['--links','links.json','--typo']]) {
    const r=spawnSync(process.execPath,[cli,'test-plan','--base','HEAD','--json',...args],{cwd,encoding:'utf8'});
    assert.equal(r.status,2);
    assert.equal(r.stdout,'');
  }
});

test('an unreadable nested test inventory cannot produce a selected subset', async t => {
  if (process.platform === 'win32') { t.skip('permission-bit control is Unix-specific'); return; }
  const cwd = await fixture(t);
  const hidden = join(cwd, 'test/hidden');
  await mkdir(hidden);
  await writeFile(join(hidden, 'another.test.js'), "test('another [okproof:1.1]', () => { expect(advance(2)).toBe(3); });\n");
  await writeFile(join(cwd, '.gitignore'), 'test/hidden/\n');
  git(cwd, 'add', '.'); git(cwd, 'commit', '-qm', 'ignore local generated tests');
  await writeFile(join(cwd, 'src/advance.js'), 'export const advance = n => n+2;\n');
  await chmod(hidden, 0);
  try {
    try { await readdir(hidden); t.skip('runner can read the restricted directory'); return; }
    catch (e) { assert.equal((e as NodeJS.ErrnoException).code, 'EACCES'); }
    const r=plan(cwd);
    assert.equal(r.mode,'full');
    assert.ok(r.reasons.some((x:{code:string})=>x.code==='test-inventory-incomplete'));
  } finally { await chmod(hidden, 0o700); }
});

test('ignored untracked links cannot replace a manifest committed at the base', async t => {
  const cwd=await fixture(t);
  await writeFile(join(cwd,'.gitignore'),'local-links.json\n');
  git(cwd,'add','.'); git(cwd,'commit','-qm','ignore alternate links');
  await writeFile(join(cwd,'local-links.json'), JSON.stringify({schemaVersion:1,links:[{path:'src/advance.js',criteria:['1.2']}]}));
  await writeFile(join(cwd,'src/advance.js'),'export const advance = n => n+2;\n');
  const r=plan(cwd,'--links','local-links.json');
  assert.equal(r.mode,'full');
  assert.ok(r.reasons.some((x:{code:string})=>x.code==='links-unverifiable'));
});
test('assume-unchanged and skip-worktree cannot hide a manifest edit', async t => {
  for (const flag of ['--assume-unchanged','--skip-worktree']) {
    const cwd=await fixture(t);
    git(cwd,'update-index',flag,'links.json');
    await writeFile(join(cwd,'links.json'), JSON.stringify({schemaVersion:1,links:[{path:'src/advance.js',criteria:['1.2']}]}));
    await writeFile(join(cwd,'src/advance.js'),'export const advance = n => n+2;\n');
    assert.doesNotMatch(git(cwd,'diff','--name-only','HEAD'),/links\.json/);
    const r=plan(cwd);
    assert.equal(r.mode,'full',flag);
    assert.ok(r.reasons.some((x:{code:string})=>x.code==='links-changed'),flag);
  }
});
test('missing local manifest recommends the full suite instead of crashing', async t => {
  const cwd=await fixture(t);
  await rm(join(cwd,'links.json'));
  await writeFile(join(cwd,'src/advance.js'),'export const advance = n => n+2;\n');
  const r=plan(cwd);
  assert.equal(r.mode,'full');
  assert.ok(r.reasons.some((x:{code:string})=>x.code==='links-unverifiable'));
});
test('symlinked test files and directories do not silently disappear', async t => {
  if (process.platform === 'win32') { t.skip('symlink fixture requires Unix permission model'); return; }
  for (const kind of ['file','dir'] as const) {
    const cwd=await fixture(t);
    if(kind==='file') await symlink('counter.test.js',join(cwd,'test/linked.test.js'));
    else await symlink('test',join(cwd,'linked-tests'));
    git(cwd,'add','.'); git(cwd,'commit','-qm','linked test inventory');
    await writeFile(join(cwd,'src/advance.js'),'export const advance = n => n+2;\n');
    const r=plan(cwd);
    assert.equal(r.mode,'full',kind);
    assert.ok(r.reasons.some((x:{code:string})=>x.code==='test-inventory-incomplete'),kind);
  }
});
test('unsupported test-like files prevent a selected subset', async t => {
  const cwd=await fixture(t);
  await writeFile(join(cwd,'test/other.spec.custom'),'another [okproof:1.1]\n');
  git(cwd,'add','.'); git(cwd,'commit','-qm','custom test');
  await writeFile(join(cwd,'src/advance.js'),'export const advance = n => n+2;\n');
  const r=plan(cwd);
  assert.equal(r.mode,'full');
  assert.ok(r.reasons.some((x:{code:string})=>x.code==='test-inventory-incomplete'));
});

test('assume-unchanged index path cannot suppress another criterion edit when a path is mapped [okproof:174.2]', async t => {
  const cwd = await fixture(t);
  git(cwd, 'update-index', '--assume-unchanged', 'src/reset.js');
  await writeFile(join(cwd, 'src/reset.js'), 'export const reset = () => 7;\n');
  await writeFile(join(cwd, 'src/advance.js'), 'export const advance = n => n+2;\n');
  assert.equal(git(cwd, 'diff', '--name-only', 'HEAD'), 'src/advance.js');
  const r = plan(cwd);
  assert.equal(r.mode, 'full');
  assert.ok(r.reasons.some((x:{code:string}) => x.code === 'index-inventory-uncertain'));
});


test('installed capabilities advertise test-plan as advisory and read-only [okproof:174.4]', () => {
  const r = spawnSync(process.execPath, [cli, 'capabilities', '--json'], {encoding:'utf8'});
  assert.equal(r.status, 0, r.stderr);
  const entry = JSON.parse(r.stdout).commands.find((c: {name:string}) => c.name === 'test-plan');
  assert.deepEqual(entry.options, ['--base','--json','--links']);
  assert.deepEqual(entry.effects, ['read','run']);
  assert.match(entry.conditions.join(' '), /never changes proof verdicts/);
});

test('unsupported file inside a recognized test directory requires full suite [okproof:174.2]', async t => {
  const cwd=await fixture(t);
  await writeFile(join(cwd,'test/checkout.feature'),'Feature: checkout\n');
  git(cwd,'add','.'); git(cwd,'commit','-qm','unsupported runner input');
  await writeFile(join(cwd,'src/advance.js'),'export const advance = n => n+2;\n');
  const r=plan(cwd);
  assert.equal(r.mode,'full');
  assert.ok(r.reasons.some((x:{code:string})=>x.code==='test-inventory-incomplete'));
});

test('ignored mapped input cannot silently narrow the plan [okproof:174.2]', async t => {
  const cwd=await fixture(t);
  await writeFile(join(cwd,'.gitignore'),'src/local.js\n');
  await writeFile(join(cwd,'links.json'),JSON.stringify({schemaVersion:1,links:[{path:'src/advance.js',criteria:['1.1']},{path:'src/local.js',shared:true}]}));
  git(cwd,'add','.'); git(cwd,'commit','-qm','map ignored shared input');
  await writeFile(join(cwd,'src/local.js'),'export const local = 9;\n');
  await writeFile(join(cwd,'src/advance.js'),'export const advance = n => n+2;\n');
  const r=plan(cwd);
  assert.equal(r.mode,'full');
  assert.ok(r.reasons.some((x:{code:string})=>x.code==='link-not-tracked'));
});
