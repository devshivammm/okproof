// The designated native CI leg must actually execute every test. Node's TAP
// reporter can otherwise exit successfully when pytest is absent and tests skip.
import { readFileSync } from 'node:fs';

const fields = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
try {
  const counts = new Map();
  for (const line of readFileSync(0, 'utf8').split(/\r?\n/)) {
    // Only the top-level reporter summary, not TAP diagnostics or subtest comments.
    const field = /^#\s*(tests|pass|fail|cancelled|skipped|todo)(?=\s|:|$)/.exec(line)?.[1];
    if (!field) continue;
    const exact = /^# (tests|pass|fail|cancelled|skipped|todo) (0|[1-9]\d*)$/.exec(line);
    if (!exact || !Number.isSafeInteger(Number(exact[2])) || counts.has(field)) {
      throw new Error('malformed or duplicate ' + field + ' count');
    }
    counts.set(field, Number(exact[2]));
  }
  if (fields.some(field => !counts.has(field))) throw new Error('missing test count');
  const total = counts.get('tests');
  if (total === 0 || counts.get('pass') !== total ||
      ['fail', 'cancelled', 'skipped', 'todo'].some(field => counts.get(field) !== 0)) {
    throw new Error('expected all reported tests to pass, with no skipped, failed, cancelled or TODO tests');
  }
  console.log('Native pytest summary: ' + total + '/' + total + ' passed, zero skips.');
} catch (error) {
  console.error('Native pytest summary: ' + (error instanceof Error ? error.message : 'could not read TAP output'));
  process.exitCode = 1;
}
