// A Spec Kit feature spec (`specs/<feature>/spec.md`):
//
//   ### User Story 1 - Sign in (Priority: P1)
//   **Acceptance Scenarios**:
//   1. **Given** a member, **When** they sign in, **Then** they see the dashboard
//   ...
//   - **FR-001**: System MUST let a member sign in
//
// One criterion per functional requirement line (`FR-001` becomes `fr-001`) and one per acceptance scenario, a list item
// that starts with Given and has a When and a Then, numbered within its user story (`us1-2`). A scenario outside any
// "User Story <n>" heading is `as-1`, `as-2`, ... in order. Success criteria (`SC-001`) and edge cases are not read.
import { blocks, hasWord, idFrom, isNormative, norm, slug, startsWithWord, type SpecCriterion, type SpecOmission } from './common.js';

/** `FR-001: text` (the bold markers are already gone); undefined when the line is not a functional requirement. */
function functionalRequirement(text: string): SpecCriterion | undefined {
  if (text.slice(0, 3).toUpperCase() !== 'FR-') return undefined;
  let i = 3;
  while (i < text.length && i < 40 && ((text[i]! >= '0' && text[i]! <= '9') || (text[i]! >= 'a' && text[i]! <= 'z') || (text[i]! >= 'A' && text[i]! <= 'Z') || text[i] === '-')) i++;
  let id = text.slice(0, i);
  while (id.endsWith('-')) id = id.slice(0, -1);
  let at = id.length;
  while (at < text.length && ' \t:-–—'.includes(text[at]!)) at++;
  const rest = text.slice(at).trim();
  const sid = idFrom(id, 'fr');
  return sid === undefined || id.length <= 3 || rest === '' ? undefined : { id: sid, text: `${id}: ${rest}` };
}

/** The story number of a "User Story <n>" heading, or undefined. */
function storyNumber(text: string): string | undefined {
  // Heading formatting must not change the identity of an otherwise unchanged story.
  const heading = norm(text);
  if (!startsWithWord(heading, 'USER')) return undefined;
  const words = heading.slice(0, 40).split(' ');
  if (words[1]?.toUpperCase() !== 'STORY' || words[2] === undefined) return undefined;
  const n = slug(words[2]);
  return n !== '' && [...n].every((ch) => ch >= '0' && ch <= '9') ? n : undefined;
}

/** Identify an intentionally ignored section without echoing the heading text. */
function skippedSection(text: string): string | undefined {
  const t = text.toLowerCase();
  return ['edge case', 'success criteria', 'out of scope', 'assumptions'].find((kind) => t.startsWith(kind));
}

export function parseSpecKit(text: string, omissions?: SpecOmission[]): SpecCriterion[] {
  const out: SpecCriterion[] = [];
  let story: string | undefined;
  let storyLevel = 0;
  let skipLevel = 0; // inside a skipped section: its heading level; 0 when not
  let requirementsLevel = 0;
  let n = 0;
  let loose = 0;
  for (const b of blocks(text)) {
    if (b.kind === 'heading') {
      if (skipLevel > 0 && b.level <= skipLevel) skipLevel = 0;
      if (b.level <= requirementsLevel) requirementsLevel = 0;
      if (['requirements', 'functional requirements'].includes(b.text.toLowerCase().replace(/:$/, ''))) requirementsLevel = b.level;
      const s = storyNumber(b.text);
      if (s !== undefined) {
        story = s;
        storyLevel = b.level;
        n = 0;
      } else {
        // a heading at or above the story's own level closes the story: "### Edge Cases" after "### User Story 1"
        if (story !== undefined && b.level <= storyLevel) story = undefined;
        const skipped = skipLevel === 0 ? skippedSection(b.text) : undefined;
        if (skipped) {
          skipLevel = b.level;
          omissions?.push({ line: b.line, kind: 'skipped', reason: `Spec Kit does not import the ${skipped} section` });
        }
      }
      continue;
    }
    if (skipLevel > 0) continue;
    const fr = functionalRequirement(b.text);
    if (fr) {
      out.push(fr);
      continue;
    }
    const given = startsWithWord(b.text, 'GIVEN');
    if (b.kind === 'item' && given && hasWord(b.text, 'WHEN') && hasWord(b.text, 'THEN')) {
      out.push({ id: story === undefined ? `as-${++loose}` : `us${story}-${++n}`, text: b.text });
    } else if (omissions) {
      const prefix = b.text.slice(0, 3).toUpperCase();
      if (prefix === 'SC-' && /[0-9]/.test(b.text[3] ?? '')) {
        omissions.push({ line: b.line, kind: 'skipped', reason: 'Spec Kit does not import standalone success criterion entries' });
      } else if (given && (b.kind === 'item' || hasWord(b.text, 'WHEN') || hasWord(b.text, 'THEN'))) {
        omissions.push({ line: b.line, kind: 'unrecognized', reason: 'expected a list item with Given, When and Then' });
      } else if (prefix === 'FR-' || (b.kind === 'item' && requirementsLevel > 0 && isNormative(b.text))) {
        omissions.push({ line: b.line, kind: 'unrecognized', reason: 'expected an FR-<id> functional requirement with text' });
      }
    }
  }
  return out;
}
