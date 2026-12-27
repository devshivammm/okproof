import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './helpers/clean-env.js';
import { EXTRA_FORMATS } from '../src/formats.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: cleanEnv(), timeout: 15_000 });

test('<command> --help and help <command> print only that command', () => {
  for (const r of [run('gate', '--help'), run('gate', '-h'), run('help', 'gate')]) {
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^Usage:\n {2}okproof gate /);
    assert.doesNotMatch(r.stdout, /okproof ingest /);
  }
});

test('help for an unknown command exits 2 and prints the full usage', () => {
  const r = run('nope', '--help');
  assert.equal(r.status, 2);
  assert.match(r.stdout, /Unknown command "nope"/);
  assert.match(r.stdout, /okproof ingest /);
});

test('--help alone still prints every command', () => {
  const r = run('--help');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /okproof gate /);
  assert.match(r.stdout, /okproof mcp /);
});

// Read the shipped dispatcher, not the help text, to discover the command set.
// This includes the help/version branches that run before regular dispatch.
function supportedCommands(): string[] {
  const compiled = readFileSync(cli, 'utf8');
  const matches = compiled.matchAll(/(?:\bcmd|\bargv\[0\])\s*===\s*['"]([a-z][a-z0-9-]*)['"]/g);
  return [...new Set([...matches].map((match) => match[1]!))].sort();
}

function usageCommands(usage: string): string[] {
  return [...usage.matchAll(/^  okproof ([a-z][a-z0-9-]*)(?= |$)/gm)].map((match) => match[1]!);
}

test('global help matches the shipped dispatch branches [okproof:204.2]', () => {
  const commands = supportedCommands();
  assert.ok(commands.includes('page') && commands.includes('harden'), 'the dispatcher extractor must see feature routes');
  const help = run('--help');
  assert.equal(help.status, 0, help.stderr);
  assert.deepEqual([...new Set(usageCommands(help.stdout))].sort(), commands);
});

test('both forms of help handle every public command [okproof:204.1] [okproof:204.4]', () => {
  for (const command of supportedCommands()) {
    const named = run('help', command);
    const flagged = run(command, '--help');
    for (const result of [named, flagged]) {
      assert.equal(result.status, 0, `help for "${command}": ${result.stdout}${result.stderr}`);
      assert.equal(result.stderr, '');
      assert.deepEqual([...new Set(usageCommands(result.stdout))], [command]);
    }
    assert.equal(named.stdout, flagged.stdout, command);
  }
  assert.match(run('page', '--help').stdout, /--out.*--title.*ledger.*oldest first/);
  assert.match(run('harden', '--help').stdout, /--runner playwright\|node-test.*--replays.*--replay.*--chrome/);
  assert.match(run('manual', '--help').stdout, /^  okproof manual add\b/m);
  assert.match(run('manual', '--help').stdout, /^  okproof manual check\b/m);
});

test('help handles unknown commands before any command side effects [okproof:204.3]', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-help-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const here = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: 'utf8', env: cleanEnv({ PATH: cwd }), timeout: 15_000,
  });
  for (const args of [
    ['page', '--out', 'should-not-write.html', 'absent.json', '--help'],
    ['harden', 'absent.json', '--replay', '--chrome', 'absent-browser', '--help'],
    ['doctor', '--no-network', '--help'],
    ['init', '--yes', '--workflow', '--hooks', '--help'],
  ]) {
    const result = here(...args);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(usageCommands(result.stdout), [args[0]]);
  }
  const missing = here('help', 'not-a-command');
  assert.equal(missing.status, 2);
  assert.match(missing.stdout, /Unknown command "not-a-command"/);
  assert.match(missing.stdout, /^Usage:/m);
  assert.deepEqual(readdirSync(cwd), []);
});

test('verify-findings help lists the full existing command synopsis', () => {
  const expected = '  okproof verify-findings <findings.json|findings.md> [--base <ref>] [--allow-commands] [--url <appUrl>] [--blocking-severity low|medium|high|critical] [--cwd <dir>] [--fuzz n] [--json] [--json-out <file>] [--md-out <file>]';
  for (const result of [run('--help'), run('help', 'verify-findings'), run('verify-findings', '--help')]) {
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.split('\n').includes(expected), result.stdout);
  }
});

test('draft help identifies the default extension for each runner and the override flag', () => {
  const r = run('draft', '--help');
  assert.equal(r.status, 0, r.stderr);
  for (const path of ['tests/okproof-<issue>.test.mjs', 'tests/okproof-<issue>.test.ts', 'tests/test_okproof_<issue>.py']) {
    assert.ok(r.stdout.includes(path), r.stdout);
  }
  assert.match(r.stdout, /--tests-out/);
});

// These are the result-based commands that pass strictAssertions into evidence evaluation.
// An agent relying on installed help must be able to discover this existing policy option.
test('result-based evidence help discloses strict assertion policy and its limits', () => {
  for (const command of ['ingest', 'gate', 'explain', 'review', 'matrix']) {
    for (const result of [run('help', command), run(command, '--help')]) {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /\[--strict-assertions\]/, `${command}: existing opt-in flag is not discoverable`);
      assert.match(result.stdout, /unknown assertion counts/i);
      assert.match(result.stdout, /fresh results/i);
      assert.match(result.stdout, /saved ledgers are not re-evaluated/i);
      assert.match(result.stdout, /gate and explain.*--results/i);
    }
  }
});

test('gate and ingest help list accepted result formats and suggest help describes the candidate cap', () => {
  const formats = ['junit', 'ctrf', ...EXTRA_FORMATS, 'testng-otr', 'junit-otr', 'nunit', 'cucumber-messages', 'go-json', 'robot-json'].join('|');
  const global = run('--help');
  assert.equal(global.status, 0, global.stderr);
  for (const command of ['gate', 'ingest', 'suggest']) {
    for (const r of [global, run('help', command), run(command, '--help')]) {
      assert.equal(r.status, 0, r.stderr);
      const line = r.stdout.split('\n').find(l => l.startsWith('  okproof ' + command + ' '));
      assert.ok(line, command);
      if (command === 'suggest') {
        assert.match(line, /\[--max <n>\].*1\.\.20.*default 3/);
      } else {
        assert.ok(line.includes('[--format ' + formats + ']'), line);
        assert.match(line, /--results <file\|glob>/);
        if (command === 'ingest') assert.match(line, /okproof ingest <file\|glob>/);
      }
    }
  }
});

test('read-only diagnostic help exposes format, directory, lint and verdict semantics', () => {
  const formats = ['junit', 'ctrf', ...EXTRA_FORMATS, 'testng-otr', 'junit-otr', 'nunit', 'cucumber-messages', 'go-json', 'robot-json'].join('|');
  const global = run('--help');
  for (const command of ['review', 'matrix', 'explain', 'suggest']) {
    for (const r of [global, run('help', command), run(command, '--help')]) {
      assert.equal(r.status, 0, r.stderr);
      const line = r.stdout.split('\n').find(l => l.startsWith('  okproof ' + command + ' '));
      assert.ok(line);
      assert.ok(line.includes('[--format ' + formats + ']'), line);
      assert.match(line, /\[--dir d\]\.\.\./);
      if (command === 'explain') {
        assert.match(line, /\[--lint \[path\|glob\]\]/);
        assert.match(line, /exit 0 means diagnosis completed, not proof passed/);
      }
      if (command === 'review') assert.match(line, /requires Git checkout.*exit 0 means diagnosis completed, not proof passed/);
      if (command === 'review' || command === 'matrix') assert.match(line, /uses source lint/);
    }
  }
  const reference = readFileSync('docs/reviewing-and-sync.md', 'utf8');
  assert.match(reference, /review.*matrix.*use source lint/);
  assert.match(reference, /explain --results.*explicit.*--lint/);
  assert.match(reference, /exit 0.*diagnosis completed, not proof passed/);
});


test('installed capabilities expose mode-specific effects without touching the project [okproof:214.1]', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'okproof-capabilities-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const invoke = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: 'utf8', env: cleanEnv({ PATH: cwd }), timeout: 10_000,
  });
  const result = invoke('capabilities', '--json');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const inventory = JSON.parse(result.stdout);
  assert.equal(inventory.schemaVersion, 1);
  assert.equal(inventory.version, invoke('--version').stdout.trim());
  assert.deepEqual(inventory.commands.map((entry: { name: string }) => entry.name).sort(), supportedCommands());
  const lookup = (name: string) => inventory.commands.find((entry: { name: string }) => entry.name === name);
  assert.deepEqual(lookup('capabilities').effects, []);
  assert.deepEqual(lookup('ci-diagnose').effects, ['read']);
  assert.ok(lookup('ci-diagnose').options.includes('--expected'));
  assert.ok(lookup('ci-diagnose').options.includes('--receipt'));
  assert.ok(lookup('gate').options.includes('--sarif'));
  assert.ok(lookup('verify').effects.includes('network'));
  assert.ok(lookup('doctor').options.includes('--no-network'));
  assert.ok(lookup('verify-findings').options.includes('--json-out'));
  assert.match(lookup('export').conditions.join(' '), /evidence-packet.*one ledger.*--policy.*--max-bytes.*stdout.*no --out/i);
  assert.deepEqual(lookup('export').effects, ['read', 'write']);
  // Check the installed inventory independently of the shared applicability table.
  const policies = {
    '--strict-assertions': ['ingest', 'gate', 'explain', 'review', 'matrix'],
    '--strict-relevance': ['ingest', 'gate', 'explain', 'lint'],
    '--max-claims': ['ingest', 'gate', 'explain', 'lint'],
    '--proof-matches-base': ['ingest', 'gate', 'review', 'matrix'],
    '--baseline': ['ingest', 'gate', 'explain', 'review', 'matrix', 'mcp'],
    '--expect-url': ['ingest', 'gate', 'explain', 'review', 'matrix', 'mcp'],
    '--expect-commit': ['ingest', 'gate', 'explain', 'review', 'matrix', 'mcp', 'manual'],
  };
  for (const [flag, applicable] of Object.entries(policies)) {
    // results-receipt owns --commit, not the generic --expect-commit flag.
    const reported = inventory.commands.filter((entry: { options: string[] }) => entry.options.includes(flag)).map((entry: { name: string }) => entry.name).sort();
    assert.deepEqual(reported, [...applicable].sort(), flag);
  }
  assert.ok(lookup('gate').options.includes('--expected-shards'));
  assert.match(lookup('manual').conditions.join(' '), /expect-commit.*check/i);
  const invalid = invoke('capabilities', '--json', '--format', 'junit');
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, '');
  assert.deepEqual(readdirSync(cwd), []);
});
