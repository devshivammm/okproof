// A reproducible demo with no browser, no network and no model: an agent claims "all 3 criteria done and tested",
// its test results show one skipped test and two passing tests with unknown assertion counts; strict okproof blocks.
//   node examples/agent-demo/run.mjs          (after `npm run build`)
// Exits 1, the gate's own exit code, when the gate blocks (which is the point); 2 if the gate unexpectedly passes.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, '..', '..', 'dist', 'src', 'cli.js');
console.log('Agent says: "Password reset is done: 3 of 3 acceptance criteria implemented and tested."\n');
const r = spawnSync(process.execPath, [cli, 'gate', '--dir', join(here, '.okproof'), '--results', join(here, 'results', 'junit.xml'), '--strict-assertions'], { encoding: 'utf8' });
process.stdout.write(r.stdout);
process.stdout.write(r.stderr);
console.log(r.status === 1 ? '\nokproof: NOT proven (exit 1). The agent was wrong.' : `\nUnexpected gate exit ${r.status}`);
process.exit(r.status === 1 ? 1 : 2);
