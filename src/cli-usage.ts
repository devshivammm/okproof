// Usage for commands outside the core usage block. Keep these lines usable by
// both top-level help and individual commands without loading their runners.
export const PAGE_USAGE = 'okproof page [--out file.html] [--title text] <ledger.json|dir>... (oldest first)';
export const HARDEN_USAGE = 'okproof harden <repro.json> [--out <test file>] [--runner playwright|node-test] [--replays <replay-results.json> | --replay [--url <baseUrl>] [--chrome <path>]]';

export function completeHelp(usage: string): string {
  const [commands, ...notes] = usage.split('\n\n');
  // These five result-based commands forward strictAssertions to evidence evaluation.
  const evidenceCommands = /^(  okproof (?:ingest|gate|explain|review|matrix) )/;
  const withEvidencePolicy = commands!.split('\n').map((line) =>
    evidenceCommands.test(line) ? `${line} [--strict-assertions]` : line).join('\n');
  const evidenceNote = 'When evaluating fresh results (ingest, review, matrix; gate and explain with --results), --strict-assertions makes passing tests with unknown assertion counts weak unless qualifying evidence is available. Known-zero counts are weak either way. Saved ledgers are not re-evaluated; use --results for fresh strict evaluation. The standalone CLI uses compatibility mode unless strict assertions are enabled.';
  const extra = [PAGE_USAGE, HARDEN_USAGE, 'okproof help [command]', 'okproof version'];
  const withFindingsHelp = withEvidencePolicy.replace(/^  okproof verify-findings .*$/m,
    '  okproof verify-findings <findings.json|findings.md> [--base <ref>] [--allow-commands] [--url <appUrl>] [--blocking-severity low|medium|high|critical] [--cwd <dir>] [--fuzz n] [--json] [--json-out <file>] [--md-out <file>]');
  return [[withFindingsHelp, ...extra.map((line) => `  ${line}`)].join('\n'), ...notes, evidenceNote].join('\n\n');
}
