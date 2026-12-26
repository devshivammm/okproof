import type { TestOutcome } from './ledger.js';

const junitFailureTypes = {
  'org.opentest4j.AssertionFailedError': 'assertion',
  'java.lang.AssertionError': 'assertion',
  hookFailed: 'hook',
  testTimeoutFailure: 'timeout',
  cancelledByParent: 'interrupted',
} as const;

type JUnitMarker = keyof typeof junitFailureTypes;
export type FailureDiagnostic =
  | { kind: (typeof junitFailureTypes)[JUnitMarker]; source: 'junit.failure.type'; marker: JUnitMarker }
  | { kind: 'setup'; source: 'robot.setup.status'; marker: 'FAIL' };

export function junitFailureDiagnostic(type: unknown): FailureDiagnostic | undefined {
  if (typeof type === 'string' && Object.hasOwn(junitFailureTypes, type)) {
    const marker = type as JUnitMarker;
    return { kind: junitFailureTypes[marker], source: 'junit.failure.type', marker };
  }
  return undefined;
}

export function validFailureDiagnostic(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 3) return false;
  const diag = value as Partial<FailureDiagnostic>;
  if (diag.source === 'robot.setup.status') return diag.kind === 'setup' && diag.marker === 'FAIL';
  return diag.source === 'junit.failure.type' && junitFailureDiagnostic(diag.marker)?.kind === diag.kind && diag.kind !== undefined;
}

export function failureDetails(outcome: TestOutcome): FailureDiagnostic | { kind: 'unknown' } | undefined {
  return outcome.status === 'failed' ? outcome.failureDiagnostic ?? { kind: 'unknown' } : undefined;
}

export function failureText(diagnostic: NonNullable<ReturnType<typeof failureDetails>>): string {
  return diagnostic.kind === 'unknown' ? 'failure cause unknown' :
    `reported ${diagnostic.kind} marker (${diagnostic.source}=${diagnostic.marker})`;
}
