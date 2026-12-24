// OpenSpec delta specs (`openspec/changes/<name>/specs/<area>/spec.md`), and the base specs they change:
//
//   ## ADDED Requirements
//   ### Requirement: Session expiry
//   The system SHALL expire idle sessions.
//   #### Scenario: Idle session
//   - **WHEN** a session is idle for 30 minutes
//   - **THEN** the session is closed
//
// One criterion per `#### Scenario: <name>`. The id is the requirement name and the scenario name, slugged
// (`session-expiry-idle-session`); the text is the scenario name followed by its WHEN / THEN / AND / GIVEN bullets.
// Scenarios under a `## REMOVED Requirements` or `## RENAMED Requirements` heading are not criteria.
import { blocks, slug, startsWithWord, withLetter, type SpecCriterion, type SpecOmission } from './common.js';

const STEPS = ['GIVEN', 'WHEN', 'THEN', 'AND', 'BUT'];

/** The name after "Requirement:" / "Scenario:" in a heading, or undefined when the heading is not of that kind. */
function named(text: string, kind: string): string | undefined {
  if (!startsWithWord(text, kind)) return undefined;
  const rest = text.slice(kind.length).trimStart();
  return rest.startsWith(':') ? rest.slice(1).trim() : undefined;
}

export function parseOpenSpec(text: string, omissions?: SpecOmission[]): SpecCriterion[] {
  const out: SpecCriterion[] = [];
  let skip = false; // inside a REMOVED / RENAMED section
  let req = '';
  let requirement: { line: number; level: number; previous: number; reported: boolean } | undefined;
  const endRequirement = (): void => {
    if (requirement && out.length === requirement.previous && !requirement.reported) omissions?.push({
      line: requirement.line, kind: 'unrecognized', reason: 'OpenSpec requirement has no named scenarios',
    });
    requirement = undefined;
  };
  let current: { id: string; name: string; line: number; steps: string[] } | undefined;
  const flush = (): void => {
    if (!current) return;
    if (current.steps.length === 0) omissions?.push({
      line: current.line, kind: 'unrecognized', reason: 'OpenSpec scenario has no supported steps; use GIVEN, WHEN, THEN, AND or BUT list items',
    });
    out.push({ id: current.id, text: current.steps.length > 0 ? `${current.name}: ${current.steps.join(' ')}` : current.name });
    current = undefined;
  };
  for (const b of blocks(text)) {
    if (b.kind === 'heading') {
      flush();
      const r = named(b.text, 'Requirement');
      const sc = named(b.text, 'Scenario');
      // Keep the same-level named scenarios that the existing importer associates with a requirement.
      // Levels 1 and 2 still start separate sections and reset the requirement.
      const sameLevelScenario = b.level > 2 && b.level === requirement?.level && sc !== undefined && sc !== '';
      if (requirement && (r !== undefined || (b.level <= requirement.level && !sameLevelScenario))) endRequirement();
      if (b.level <= 2) {
        const removed = startsWithWord(b.text, 'REMOVED');
        skip = removed || startsWithWord(b.text, 'RENAMED');
        req = '';
        if (skip) omissions?.push({
          line: b.line, kind: 'skipped', reason: removed ? 'REMOVED sections do not add criteria' : 'RENAMED sections do not add criteria',
        });
      }
      if (r !== undefined) {
        req = slug(r);
        if (!skip && omissions) requirement = { line: b.line, level: b.level, previous: out.length, reported: false };
      }
      if (!skip && (sc === '' || (sc === undefined && b.level === 4 && requirement && startsWithWord(b.text, 'SCENARIO')))) {
        omissions?.push({ line: b.line, kind: 'unrecognized', reason: 'expected a heading of the form Scenario: <name>' });
        if (requirement) requirement.reported = true;
      }
      if (sc !== undefined && sc !== '' && !skip) {
        const id = withLetter([req, slug(sc)].filter((p) => p !== '').join('-'), 'sc');
        current = { id, name: sc, line: b.line, steps: [] };
      }
      continue;
    }
    if (current && STEPS.some((w) => startsWithWord(b.text, w))) {
      if (b.kind === 'item') current.steps.push(b.text);
      else omissions?.push({ line: b.line, kind: 'unrecognized', reason: 'OpenSpec scenario steps must be list items' });
    }
  }
  flush();
  endRequirement();
  return out;
}
