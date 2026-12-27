// Keep compatibility with earlier versions that accepted global evidence flags on
// every command, but tell callers when an explicit flag cannot affect that command.
// Environment defaults are deliberately not recorded as explicit CLI requests.
const evidenceCommands = ['ingest', 'gate', 'explain', 'review', 'matrix'];
const lintCommands = ['ingest', 'gate', 'explain', 'lint'];
export const POLICY_COMMANDS: Readonly<Record<string, readonly string[]>> = {
  '--strict-assertions': evidenceCommands,
  '--strict-relevance': lintCommands,
  '--max-claims': lintCommands,
  '--lint': ['ingest', 'gate', 'explain'],
  '--min-level': [...evidenceCommands, 'criteria-diff'],
  '--proof-matches-base': ['ingest', 'gate', 'review', 'matrix'],
  '--allow-quarantined': evidenceCommands,
  '--checks': ['gate'],
  '--tag-scope': evidenceCommands,
  '--expect-commit': [...evidenceCommands, 'mcp'],
  '--expect-url': [...evidenceCommands, 'mcp'],
  '--baseline': [...evidenceCommands, 'mcp'],
  '--tests': [...lintCommands, 'suggest', 'migrate-ids'],
  '--format': [...evidenceCommands, 'suggest', 'diff', 'revert-check', 'red-first', 'export'],
};
