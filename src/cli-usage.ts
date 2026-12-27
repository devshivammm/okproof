// Usage for commands outside the core usage block. Keep these lines usable by
// both top-level help and individual commands without loading their runners.
import { RESULT_FORMATS } from './formats.js';
export const PAGE_USAGE = 'okproof page [--out file.html] [--title text] <ledger.json|dir>... (oldest first)';
export const HARDEN_USAGE = 'okproof harden <repro.json> [--out <test file>] [--runner playwright|node-test] [--replays <replay-results.json> | --replay [--url <baseUrl>] [--chrome <path>]]';

export function completeHelp(usage: string): string {
  const [commands, ...notes] = usage.split('\n\n');
  // These five result-based commands forward strictAssertions to evidence evaluation.
  const evidenceCommands = /^(  okproof (?:ingest|gate|explain|review|matrix) )/;
  const formatNames = RESULT_FORMATS.join('|');
  const withEvidencePolicy = commands!.split('\n').map((line) => {
    if (/^  okproof (?:gate|ingest) /.test(line)) {
      line = line.replace('<junit.xml|ctrf.json|glob>', '<file|glob>')
        .replace('<junit.xml|ctrf.json>', '<file|glob>...')
        .replace('--format junit|ctrf', `--format ${formatNames}`);
    }
    if (/^  okproof (?:review|matrix|explain|suggest) /.test(line)) {
      line = line.replace('--results <file|glob>...', `--results <file|glob>... [--format ${formatNames}]`);
    }
    if (/^  okproof (?:explain|suggest) /.test(line)) {
      line = line.replace('[--json]', '[--dir d]... [--json]');
    }
    if (line.startsWith('  okproof explain ')) {
      line = line.replace('[--json]', '[--lint [path|glob]] [--json]');
    }
    if (line.startsWith('  okproof suggest ')) {
      line = line.replace('[--json]', '[--max <n>] [--json] (candidates per criterion: 1..20, default 3)');
    }
    if (line.startsWith('  okproof gate ')) line += ' [--expected-shards N] [--require-complete-run]';
    if (evidenceCommands.test(line)) line += ' [--strict-assertions]';
    if (line.startsWith('  okproof review ')) return line + ' (requires Git checkout; uses source lint; exit 0 means diagnosis completed, not proof passed)';
    if (line.startsWith('  okproof matrix ')) return line + ' (uses source lint)';
    if (line.startsWith('  okproof explain ')) return line + ' (use --lint to enable source lint; exit 0 means diagnosis completed, not proof passed)';
    return line;
  }).join('\n');
  const evidenceNote = 'When evaluating fresh results (ingest, review, matrix; gate and explain with --results), --strict-assertions makes passing tests with unknown assertion counts weak unless qualifying evidence is available. Known-zero counts are weak either way. Saved ledgers are not re-evaluated; use --results for fresh strict evaluation. The standalone CLI uses compatibility mode unless strict assertions are enabled. Explicit evidence flags that do not apply to a command produce a warning on stderr; check lists criteria, not a proof verdict.';
  const extra = [PAGE_USAGE, HARDEN_USAGE, 'okproof results-receipt sign <results> --key <private.pem> --commit <sha> --nonce <base64url> --out <receipt>', 'okproof results-receipt verify <results> --key <public.pem> --commit <sha> --nonce <base64url> --receipt <receipt>', 'okproof ci-diagnose --expected <identity.json> --receipt <receipt.json> [--json] (advisory only)', 'okproof test-plan --base <ref> --links <file> [--json] (advisory only)', 'okproof help [command]', 'okproof version', 'okproof capabilities --json'];
  const withFindingsHelp = withEvidencePolicy.replace(/^  okproof verify-findings .*$/m,
    '  okproof verify-findings <findings.json|findings.md> [--base <ref>] [--allow-commands] [--url <appUrl>] [--blocking-severity low|medium|high|critical] [--cwd <dir>] [--fuzz n] [--json] [--json-out <file>] [--md-out <file>]');
  return [[withFindingsHelp, ...extra.map((line) => `  ${line}`)].join('\n'), ...notes, evidenceNote].join('\n\n');
}
