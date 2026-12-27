// Advisory scheduling only. Explicit path links describe known impact, not proof.
import { createHash } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveCriteriaBaseInfo } from './criteria-diff.js';
import { gitText } from './git-util.js';
import { analyzeFile, discoverTestFiles, MAX_FILE_BYTES } from './lint.js';
import { parseProof, readProofFileSafe, readRegularFileCapped } from './proof.js';
import { isTestFile, repoRoot } from './worktree.js';

const MAX_LINKS = 5000;
const MAX_CHANGES = 10000;
const MAX_TESTS = 10000;
const MAX_PROOFS = 5000;
const ordered = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

interface Link {
  path: string;
  criteria: string[];
  shared: boolean;
}
interface Change {
  status: string;
  path: string;
}
interface Reason {
  code: string;
  path?: string;
  criterion?: string;
}
interface PlannedTest {
  file: string;
  line: number;
  name: string;
  criteria: string[];
  reasons: string[];
}
interface Plan {
  schemaVersion: 1;
  command: 'test-plan';
  advisory: true;
  mode: 'selected' | 'full';
  base: string;
  head: string;
  changes: Change[];
  criteria: string[];
  tests: PlannedTest[];
  reasons: Reason[];
}

/** Portable, exact repo-relative names only (not patterns or shell arguments). */
function isPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 &&
    !/[\x00-\x1f\x7f\\:*?\[\]]/.test(value) && value.split('/').every(p => p !== '' && p !== '.' && p !== '..');
}
const isCriterion = (v: unknown): v is string => typeof v === 'string' && /^[\w-]+\.[a-z0-9-]+$/.test(v) && v.length <= 200;
function readLinks(raw: string): Link[] {
  const data: unknown = JSON.parse(raw);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid test-plan links document.');
  const doc = data as Record<string, unknown>;
  if (doc.schemaVersion !== 1 || !Array.isArray(doc.links) || doc.links.length > MAX_LINKS ||
      Object.keys(doc).some(k => !['schemaVersion', 'links'].includes(k))) throw new Error('Expected a schemaVersion 1 links array (at most 5000 entries).');
  return doc.links.map((value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid test-plan link.');
    const row = value as Record<string, unknown>;
    if (!isPath(row.path) || Object.keys(row).some(k => !['path', 'shared', 'criteria'].includes(k))) throw new Error('Each link needs an exact repository-relative path.');
    if (row.shared === true && row.criteria === undefined) return {path: row.path, shared: true, criteria: []};
    if (row.shared !== undefined || !Array.isArray(row.criteria) || row.criteria.length < 1 || row.criteria.length > 100 ||
        !row.criteria.every(isCriterion) || new Set(row.criteria).size !== row.criteria.length) {
      throw new Error('Each link needs unique criterion IDs, or shared: true, but not both.');
    }
    return {path: row.path, shared: false, criteria: row.criteria as string[]};
  });
}

/** Compare the bytes already read against the regular blob in the exact base tree.
 * A Git working-tree diff is not sufficient: ignored and index-hidden edits can disappear.
 */
async function verifiedLinks(root: string, base: string, linksPath: string): Promise<{ links: Link[]; reason?: Reason }> {
  const unavailable = (): { links: Link[]; reason: Reason } => ({links: [], reason: {code: 'links-unverifiable', path: linksPath}});
  try {
    const entry=gitText(['--literal-pathspecs','ls-tree','--full-tree','-z',base,'--',linksPath],root);
    const blob=/^100(?:644|755) blob ([0-9a-f]{40}|[0-9a-f]{64})\t([^\0]+)\0$/.exec(entry);
    if (!blob || blob[2]!==linksPath) return unavailable();
    const path=resolve(root,linksPath);
    if (await realpath(path)!==path) return unavailable();
    const doc=await readRegularFileCapped(path,MAX_FILE_BYTES);
    // The capped reader decodes UTF-8. A replacement scalar may be lossy: do
    // not assert byte identity in that case, even if the decoded JSON is valid.
    if ('skipped' in doc || doc.text.includes('\uFFFD')) return unavailable();
    const bytes=Buffer.from(doc.text,'utf8');
    const digest=createHash(blob[1]!.length===40?'sha1':'sha256').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    if (digest!==blob[1]) return {links:[],reason:{code:'links-changed',path:linksPath}};
    return {links:readLinks(doc.text)};
  } catch {return unavailable();}
}

/** A static scanner recognizes regular test sources, not arbitrary runner
 * inventory. Refuse linked paths and recognizable unsupported test names;
 * don't follow or read their contents, or silently claim a complete subset.
 */
async function supportedInventory(root: string, files: string[]): Promise<boolean> {
  const known=new Set(files);
  const skip=new Set(['node_modules','dist','.git']);
  const stack=[root];
  let visited=0;
  while(stack.length) {
    const dir=stack.pop()!;
    for(const entry of await readdir(dir,{withFileTypes:true})) {
      if(++visited>200_000) return false;
      if(skip.has(entry.name)) continue;
      const path=join(dir,entry.name);
      if(entry.isSymbolicLink()) return false;
      if(entry.isDirectory()) stack.push(path);
      else if(isTestFile(relative(root,path).split(sep).join('/')) && (!entry.isFile() || !known.has(path))) return false;
    }
  }
  return true;
}

function changesSince(root: string, base: string): Change[] {
  // --no-renames intentionally reports rename as delete + add; either requires full suite.
  const chunks = gitText(['diff','--no-ext-diff','--no-textconv','--ignore-submodules=none','--no-renames','--name-status','-z',base,'--'], root).split('\0');
  if (chunks.pop() !== '' || chunks.length % 2 !== 0) throw new Error('Invalid git change-list response.');
  const out: Change[] = [];
  for (let i = 0; i < chunks.length; i += 2) out.push({status: chunks[i]!, path: chunks[i+1]!});
  for (const path of gitText(['ls-files','--others','--exclude-standard','-z'], root).split('\0')) if (path !== '') out.push({status:'A', path});
  return out.sort((a,b)=>ordered(a.path,b.path)||ordered(a.status,b.status));
}

/** Reject ambiguous or linked proof paths rather than silently treating a partial inventory as complete. */
async function knownCriteria(root:string):Promise<Set<string>> {
  const dir = join(root,'.okproof');
  if (!(await lstat(dir)).isDirectory() || await realpath(dir) !== dir) throw new Error('Unavailable proof directory.');
  const files = (await readdir(dir)).filter(n=>n.endsWith('.md')&&!n.startsWith('ledger-')).sort(ordered);
  if (!files.length || files.length > MAX_PROOFS) throw new Error('Unavailable proof inventory.');
  const known = new Set<string>();
  for (const file of files) {
    const r=await readProofFileSafe(join(dir,file));
    if ('skipped' in r) throw new Error('Unreadable proof file.');
    for(const c of parseProof(r.text).criteria) {
      if (known.has(c.id)) throw new Error('Ambiguous criterion ID.');
      known.add(c.id);
    }
  }
  return known;
}

export async function createTestPlan(cwd:string, baseRef:string, linksPath:string):Promise<Plan> {
  const root=await realpath(repoRoot(cwd));
  if (!isPath(linksPath)) throw new Error('--links needs an exact repository-relative file path.');
  const info=resolveCriteriaBaseInfo(root,baseRef);
  const manifest=await verifiedLinks(root,info.sha,linksPath);
  const links=manifest.links;
  const head=gitText(['rev-parse','HEAD'],root).trim();
  const changes=changesSince(root,info.sha);
  const reasons:Reason[]=manifest.reason?[manifest.reason]:[];
  // The index can hide changes from diff when paths are marked assume-unchanged
  // or skip-worktree. Do not claim a selected subset when inventory is uncertain.
  try {
    const index = gitText(['ls-files','-v','-z'],root).split('\0');
    if (index.pop() !== '' || index.some(entry => !/^[A-Z] /.test(entry) || entry.startsWith('S '))) {
      reasons.push({code:'index-inventory-uncertain'});
    } else {
      const tracked = new Set(index.map(entry => entry.slice(2)));
      for (const link of links) if (!tracked.has(link.path)) reasons.push({code:'link-not-tracked',path:link.path});
    }
  } catch { reasons.push({code:'index-inventory-uncertain'}); }
  const criteria=new Map<string,Set<string>>();
  const byPath=new Map<string,Link[]>();
  for(const link of links) {
    const rows=byPath.get(link.path)??[];
    rows.push(link); byPath.set(link.path,rows);
  }
  if (info.comparedAgainst!=='merge-base') reasons.push({code:'unknown-merge-base'});
  if (changes.length===0) reasons.push({code:'no-changes'});
  if (changes.length>MAX_CHANGES) reasons.push({code:'change-limit'});
  for(const change of changes.slice(0,MAX_CHANGES)) {
    const rows=byPath.get(change.path)??[];
    if(change.status!=='M') reasons.push({code:'structural-change',path:change.path});
    if(change.path===linksPath && !manifest.reason) reasons.push({code:'links-changed',path:change.path});
    if(rows.length===0) reasons.push({code:'unmapped-path',path:change.path});
    else if(rows.length!==1) reasons.push({code:'ambiguous-link',path:change.path});
    else if(rows[0]!.shared) reasons.push({code:'shared-path',path:change.path});
    else for(const id of rows[0]!.criteria) {
      const paths=criteria.get(id)??new Set<string>(); paths.add(change.path); criteria.set(id,paths);
    }
  }
  const ids=[...criteria.keys()].sort(ordered);
  const selected:PlannedTest[]=[];
  if(reasons.length===0) {
    let known:Set<string> | undefined;
    try {known=await knownCriteria(root);} catch {reasons.push({code:'proof-inventory-incomplete'});}
    if(known) for(const id of ids) if(!known.has(id)) reasons.push({code:'unknown-criterion',criterion:id});
    if(reasons.length===0) {
      // Lint's default traversal is intentionally best-effort; scheduling must
      // instead recommend the full suite if any searched directory is unreadable.
      const scan=await discoverTestFiles(root,'.',true,true).catch(()=>undefined);
      if(!scan || scan.notes.length || !scan.files.length || !(await supportedInventory(root,scan.files).catch(()=>false))) reasons.push({code:'test-inventory-incomplete'});
      const covered=new Set<string>();
      for(const file of reasons.length ? [] : scan!.files) {
        try {
          const r=await readRegularFileCapped(file,MAX_FILE_BYTES);
          if('skipped' in r) {reasons.push({code:'test-inventory-incomplete'}); break;}
          const found=analyzeFile(file,r.text);
          if(found.tags.length>=5000) {reasons.push({code:'test-inventory-incomplete'}); break;}
          for(const t of found.tests) {
            if(t.suite) continue; // suite tags do not identify runnable leaf tests
            const claimed=[...new Set(t.ids.filter(id=>criteria.has(id)))].sort(ordered);
            if(!claimed.length) continue;
            claimed.forEach(id=>covered.add(id));
            const paths=[...new Set(claimed.flatMap(id=>[...criteria.get(id)!]))].sort(ordered);
            selected.push({file:relative(root,file).split(sep).join('/'),line:t.line,name:t.name,criteria:claimed,reasons:paths});
            if(selected.length>MAX_TESTS) break;
          }
          if(selected.length>MAX_TESTS) {reasons.push({code:'test-limit'});break;}
        } catch {reasons.push({code:'test-inventory-incomplete'});break;}
      }
      for(const id of ids) if(!covered.has(id)) reasons.push({code:'no-tagged-test',criterion:id});
    }
  }
  selected.sort((a,b)=>ordered(a.file,b.file)||a.line-b.line||ordered(a.name,b.name));
  return {schemaVersion:1,command:'test-plan',advisory:true,mode:reasons.length?'full':'selected',base:info.sha,head,
    changes:changes.slice(0,MAX_CHANGES),criteria:ids,tests:reasons.length?[]:selected,reasons};
}

export async function runTestPlanCli(args:string[]):Promise<number> {
  const {values}=parseArgs({args,allowPositionals:false,options:{base:{type:'string'},links:{type:'string'},json:{type:'boolean'}}});
  if(!values.base || !values.links) throw new Error('okproof test-plan needs --base <ref> and --links <file>.');
  const plan=await createTestPlan(process.cwd(),values.base,values.links);
  if(values.json) console.log(JSON.stringify(plan));
  else {
    console.log('okproof test-plan (advisory only; does not change the required gate): '+(plan.mode==='full'?'run the full test suite':'candidate tests for local iteration'));
    for(const reason of plan.reasons) console.log('  '+JSON.stringify(reason));
    for(const row of plan.tests) console.log('  '+JSON.stringify(row));
  }
  return 0;
}
