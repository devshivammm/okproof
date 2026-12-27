import { POLICY_COMMANDS } from './cli-policy.js';

// Effects are possible across supported modes. Conditions explain when an
// effect is enabled. The installed CLI answers without dispatching a command.
type Effect = 'read' | 'write' | 'run' | 'network';
type Command = { requires: string[]; effects: Effect[]; conditions?: string[]; options?: string[] };
const commands: Record<string, Command> = {
  'attestation': { requires: ['ledger', 'repository', 'authenticated GitHub CLI'], effects: ['read', 'run', 'network'], options: ['--signer-workflow', '--source-ref', '--no-pin'] },
  'brief-check': { requires: ['brief'], effects: ['read'], options: ['--json'] },
  'capabilities': { requires: [], effects: [] },
  'check': { requires: ['proof directory'], effects: ['read'] },
  'ci-diagnose': { requires: ['expected job identity file', 'receipt file'], effects: ['read'], conditions: ['Offline advisory only. Does not run tests, make network requests, or change proof verdicts.'] },
  'coverage-diff': { requires: ['Git checkout', 'base revision', 'LCOV report'], effects: ['read', 'run'] },
  'criteria-diff': { requires: ['Git checkout', 'base revision', 'proof directory'], effects: ['read', 'run'], options: ['--dir'] },
  'diff': { requires: ['Git checkout', 'base revision', 'local test command', 'results path'], effects: ['read', 'write', 'run'], conditions: ['Runs a caller-supplied test command. Its own effects depend on that command.'] },
  'doctor': { requires: [], effects: ['read', 'run', 'network'], conditions: ['--no-network disables GitHub checks.'] },
  'draft': { requires: ['issue number', 'local issue body'], effects: ['read', 'write'], conditions: ['--dry-run previews files without writing them.'] },
  'explain': { requires: ['criterion ID', 'proof directory'], effects: ['read', 'run'], conditions: ['Fresh results can read both report and Git metadata.'] },
  'export': { requires: ['ledger or directory, except metadata preview'], effects: ['read', 'write'], conditions: ['--out writes to a file.', 'The evidence-packet mode requires one ledger, --policy, and --max-bytes; writes stdout only, no --out.'] },
  'gate': { requires: ['proof directory', 'existing ledgers or result reports'], effects: ['read', 'write', 'run', 'network'],
    conditions: ['--sarif writes a file. --checks can publish a GitHub check in a configured Actions run. A base comparison uses Git.'],
    options: ['--allow-preexisting', '--allow-uncovered', '--strict-ids', '--sarif', '--require-verify', '--strict-relevance', '--max-claims'] },
  'harden': { requires: ['reproduction file'], effects: ['read', 'write', 'run', 'network'], conditions: ['--out or --replays writes a file. --replay can run a browser and access the application.'] },
  'help': { requires: [], effects: [] },
  'ingest': { requires: ['results', 'proof directory'], effects: ['read', 'write', 'run', 'network'],
    conditions: ['Writes ledgers. A configured GitHub Actions run can publish a comment or check.'],
    options: ['--require-issues', '--strict-relevance', '--max-claims'] },
  'init': { requires: [], effects: ['read', 'write', 'run'], conditions: ['Initializes local project files and optional hook configuration.'] },
  'lint': { requires: ['proof directory', 'test sources'], effects: ['read'] },
  'manual': { requires: ['proof directory'], effects: ['read', 'write'], conditions: ['add writes a manual record. check reads supplied records. --expect-commit applies to manual check only.'] },
  'matrix': { requires: ['results', 'proof directory'], effects: ['read', 'write', 'run'], conditions: ['--html writes a file.'] },
  'mcp': { requires: ['MCP client over stdio'], effects: ['read', 'write', 'run', 'network'], conditions: ['Effects depend on the selected tool. The server and caller must explicitly opt into reproduction command execution.'] },
  'migrate-ids': { requires: ['proof directory', 'test sources'], effects: ['read', 'write'], conditions: ['--dry-run previews without writing.'] },
  'page': { requires: ['ledger or directory'], effects: ['read', 'write'], conditions: ['Writes okproof-proof-page.html unless --out chooses another destination.'] },
  'red-first': { requires: ['Git checkout', 'base revision', 'local test command', 'results path'], effects: ['read', 'write', 'run'], conditions: ['Runs a caller-supplied test command. Its own effects depend on that command.'] },
  'report': { requires: ['ledger or directory'], effects: ['read', 'write'], conditions: ['Writes okproof-report.html unless --out chooses another destination.'] },
  'results-receipt': { requires: ['result report', 'local PEM key', 'expected commit', 'nonce'], effects: ['read', 'write'],
    conditions: ['Sign writes a receipt. Verify only reads the supplied inputs.'] },
  'revert-check': { requires: ['Git checkout', 'base revision', 'local test command', 'results path'], effects: ['read', 'write', 'run'], conditions: ['Runs a caller-supplied test command. Its own effects depend on that command.'] },
  'review': { requires: ['Git checkout', 'proof directory', 'results'], effects: ['read', 'run'], conditions: ['Runs Git inspection and uses local source lint.'], options: ['--md'] },
  'suggest': { requires: ['proof directory', 'test sources'], effects: ['read', 'run'], conditions: ['Fresh results can read Git metadata.'] },
  'sync': { requires: ['issue number', 'GitHub CLI unless a body file was supplied'], effects: ['read', 'write', 'run', 'network'], conditions: ['--body-file reads locally. --check does not update the proof. --push updates the GitHub issue.'] },
  'tag-hash': { requires: ['criterion ID', 'proof directory'], effects: ['read'] },
  'test-plan': { requires: ['Git checkout', 'base revision', 'links manifest', 'proof directory', 'test sources'], effects: ['read', 'run'], conditions: ['Static advisory only. Runs Git inspection, not tests; never changes proof verdicts or gate.'] },
  'tamper-check': { requires: ['Git checkout', 'base revision'], effects: ['read', 'run'] },
  'verify': { requires: ['application URL', 'local browser', 'Node.js 22+', 'model credentials for exploration'], effects: ['read', 'write', 'run', 'network'], conditions: ['--replay-only needs local reproductions and skips model exploration. Browser navigation still accesses the application.'] },
  'verify-findings': { requires: ['local findings file'], effects: ['read', 'write', 'run', 'network'], conditions: ['Runs reproductions only with explicit permission. Output flags write files.'] },
  'version': { requires: [], effects: [] },
};

function policyOptions(command: string): string[] {
  const applicable = Object.entries(POLICY_COMMANDS).filter(([, commands]) => commands.includes(command)).map(([flag]) => flag);
  // Dispatch has a subcommand-specific exception for validating manual records.
  if (command === 'manual') applicable.push('--expect-commit');
  return applicable;
}

export function cliCapabilities(version: string, help: string) {
  const usage = new Map<string, string[]>();
  for (const line of help.split('\n')) {
    const match = /^  okproof ([a-z][a-z0-9-]*)(?: |$)/.exec(line);
    if (!match) continue;
    const name = match[1]!;
    const previous = usage.get(name) ?? [];
    previous.push(line.trim());
    usage.set(name, previous);
  }
  if (usage.size !== Object.keys(commands).length || [...usage.keys()].some((name) => !Object.hasOwn(commands, name))) {
    throw new Error('The installed capability inventory does not match CLI help.');
  }
  return {
    schemaVersion: 1,
    command: 'capabilities',
    version,
    globalOptions: ['--help', '-h', '--version', '-v'],
    commands: Array.from(usage, ([name, synopses]) => {
      const { requires, effects, conditions = [], options = [] } = commands[name]!;
      const shown = synopses.flatMap((line) => [...line.matchAll(/(?:^|[^\w-])(--[a-z][a-z0-9-]*)/g)].map((match) => match[1]!));
      return { name, synopses, options: [...new Set([...shown, ...policyOptions(name), ...options])].sort(), requires, effects, conditions };
    }),
  };
}
