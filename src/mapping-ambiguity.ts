import type { LedgerEntry } from './ledger.js';

/** Shared diagnostic for ambiguous title-only OTR claims; no runtime ledger dependency. */
export function testngOtrMappingAmbiguity(entry: Pick<LedgerEntry, 'id' | 'tests'>): string | undefined {
  return entry.tests.some(t => t.ambiguousOtrClaims?.includes(entry.id))
    ? 'Ambiguous TestNG OTR title mapping matches multiple visible logical invocations; a title alone cannot identify an individual row. Use distinct reported titles to map the intended test'
    : undefined;
}
