// SARIF 2.1.0 output for `okproof gate --sarif <file>`: one result per criterion that is not met, located at its line in
// the proof file, with the claiming test (when lint found it) as a related location. GitHub code scanning shows these
// next to other alerts. Pure: the caller supplies the locations.
import { entryVerdictLabel, testngOtrMappingAmbiguity, type LedgerEntry } from './ledger.js';
import { repoPath, type CheckGroup } from './checks.js';

export const SARIF_SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';

interface SarifLocation {
  physicalLocation: { artifactLocation: { uri: string }; region: { startLine: number } };
  message?: { text: string };
  id?: number;
}

export interface SarifLog {
  $schema: string;
  version: '2.1.0';
  runs: Array<{
    tool: { driver: { name: string; informationUri: string; rules: Array<{ id: string; name: string; shortDescription: { text: string }; defaultConfiguration: { level: 'error' | 'warning' } }> } };
    results: Array<{ ruleId: string; level: 'error' | 'warning'; message: { text: string }; locations: SarifLocation[]; relatedLocations?: SarifLocation[]; partialFingerprints: { 'okproof/criterionId': string } }>;
  }>;
}

const oneLine = (s: string): string => [...s].map((c) => (c < ' ' ? ' ' : c)).join('');

function messageOf(issue: string, e: LedgerEntry): string {
  const base = `Criterion ${e.id} of #${issue} is ${entryVerdictLabel(e)}: ${oneLine(e.text)}`;
  const ambiguity = ['failed','flaky','unproven'].includes(e.verdict) && testngOtrMappingAmbiguity(e);
  const detail = ambiguity ? `. ${ambiguity}` : '';
  const bad = e.tests.filter((t) => t.status !== 'passed').map((t) => `${oneLine(t.title)} (${t.status})`);
  if (bad.length > 0) return `${base}. Failing: ${bad.join('; ')}${detail}`;
  if (e.verdict === 'insufficient') return `${base}. Evidence E${e.level ?? 0} of the E${e.required ?? 0} it requires`;
  if (e.tests.length === 0) return `${base}. No test claims it; tag one with [okproof:${e.id}]`;
  return base + detail;
}

/** The SARIF log for every criterion that is not met. Criteria with no known proof-file line are left out (SARIF needs a location). */
export function buildSarif(groups: CheckGroup[]): SarifLog {
  const results: SarifLog['runs'][0]['results'] = [];
  const verdicts = new Set<string>();
  const relevanceRules = new Set<string>();
  for (const g of groups) {
    for (const l of g.ledgers) {
      for (const e of l.entries) {
        if (e.verdict === 'met') continue;
        const proof = g.proofLines?.get(e.id);
        const uri = proof ? repoPath(proof.file) : undefined;
        if (!proof || !uri) continue;
        verdicts.add(e.verdict);
        const test = g.locations?.get(e.id);
        const testUri = test ? repoPath(test.file) : undefined;
        results.push({
          ruleId: `okproof/${e.verdict}`,
          level: 'error',
          message: { text: messageOf(l.issue, e) },
          locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: Math.max(1, proof.line) } } }],
          ...(test && testUri ? { relatedLocations: [{ id: 1, message: { text: 'claiming test' }, physicalLocation: { artifactLocation: { uri: testUri }, region: { startLine: Math.max(1, test.line) } } }] } : {}),
          partialFingerprints: { 'okproof/criterionId': e.id },
        });
      }
    }
    for (const f of g.relevanceProblems ?? []) {
      const uri = repoPath(f.file);
      if (!uri) continue;
      relevanceRules.add(f.rule);
      const proof = g.proofLines?.get(f.id);
      const proofUri = proof ? repoPath(proof.file) : undefined;
      results.push({
        ruleId: `okproof/${f.rule}`,
        level: 'error',
        message: { text: oneLine(f.message) },
        locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: Math.max(1, f.line) } } }],
        ...(proof && proofUri ? { relatedLocations: [{ id: 1, message: { text: 'acceptance criterion' }, physicalLocation: { artifactLocation: { uri: proofUri }, region: { startLine: Math.max(1, proof.line) } } }] } : {}),
        partialFingerprints: { 'okproof/criterionId': f.id },
      });
    }
  }
  return {
    $schema: SARIF_SCHEMA,
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'okproof',
            informationUri: 'https://github.com/okproof/okproof',
            rules: [
              ...[...verdicts].map((v) => ({ id: `okproof/${v}`, name: `Criterion ${v}`, shortDescription: { text: `An acceptance criterion whose verdict is ${v}` }, defaultConfiguration: { level: 'error' as const } })),
              ...[...relevanceRules].map((v) => ({ id: `okproof/${v}`, name: v, shortDescription: { text: 'A strict relevance policy violation in a tagged test' }, defaultConfiguration: { level: 'error' as const } })),
            ].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
          },
        },
        results,
      },
    ],
  };
}
