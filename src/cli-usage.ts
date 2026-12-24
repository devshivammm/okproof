// Usage for commands outside the core usage block. Keep these lines usable by
// both top-level help and individual commands without loading their runners.
import { EXTRA_FORMATS } from './formats.js';
export const PAGE_USAGE = 'okproof page [--out file.html] [--title text] <ledger.json|dir>... (oldest first)';
export const HARDEN_USAGE = 'okproof harden <repro.json> [--out <test file>] [--runner playwright|node-test] [--replays <replay-results.json> | --replay [--url <baseUrl>] [--chrome <path>]]';

export function completeHelp(usage: string): string {
  const [commands, ...notes] = usage.split('\n\n');
  // These five result-based commands forward strictAssertions to evidence evaluation.
  const evidenceCommands = /^(  okproof (?:ingest|gate|explain|review|matrix) )/;
  const formatNames = ['junit', 'ctrf', ...EXTRA_FORMATS].join('|');
  const withEvidencePolicy = commands!.split('\n').map((line) => {
    if (/^  okproof (?:gate|ingest) /.test(line)) {
      line = line.replace('<junit.xml|ctrf.json|glob>', '<file|glob>')
        .replace('<junit.xml|ctrf.json>', '<file|glob>...')
        .replace('--format junit|ctrf', `--format ${formatNames}`);
    }
    if (line.startsWith('  okproof suggest ')) {
      line = line.replace('[--json]', '[--max <n>] [--json] (candidates per criterion: 1..20, default 3)');
    }
    return evidenceCommands.test(line) ? `${line} [--strict-assertions]` : line;
  }).join('\n');
  const evidenceNote = 'When evaluating fresh results (ingest, review, matrix; gate and explain with --results), --strict-assertions makes passing tests with unknown assertion counts weak unless qualifying evidence is available. Known-zero counts are weak either way. Saved ledgers are not re-evaluated; use --results for fresh strict evaluation. The standalone CLI uses compatibility mode unless strict assertions are enabled.';
  const extra = [PAGE_USAGE, HARDEN_USAGE, 'okproof help [command]', 'okproof version'];
  return [[withEvidencePolicy, ...extra.map((line) => `  ${line}`)].join('\n'), ...notes, evidenceNote].join('\n\n');
}
