# Criteria from a spec file

`okproof sync --from <format>` converts structured requirements or specs into `- [ ] {#stable-id} text` lines,
then uses the same sync as an issue: writes `.okproof/<n>.md`, fails `--check` on spec drift,
and uses `[okproof:<n>.<id>]` test tags. Like `--table`, it uses existing spec structure.

```sh
npx okproof sync --issue 142 --from ears --body-file .kiro/specs/login/requirements.md
npx okproof sync --issue 142 --from ears --body-file .kiro/specs/login/requirements.md --check   # CI
```

`--issue <n>` names the proof file (`.okproof/142.md`); it does not have to be a real GitHub
issue when you use `--body-file`. Without `--body-file`, `--from` reads the issue body from GitHub,
as `--table` does. `--from` cannot be combined with `--table` or `--push`, and an unknown format
lists the valid ones. The title comes from `--title`, else the file's first heading.

Every format ignores fenced code blocks (a fence closes only with the same character and at least
as many of them). Text is whitespace-normalised and `**bold**` markers are dropped. Ids are lower
case letters, digits and hyphens, always with a letter (see [stable-ids.md](stable-ids.md)); two
criteria with one id are an error naming both. A file with no recognisable criteria is an error that
says what the format looks like. The parsers are plain string code and read the file in linear time.

An id comes from the spec's structure or wording, so it moves when that does, and `okproof sync`
keeps the stable ID already recorded in a proof file for a criterion with the same text. Two consequences:

- Insert a criterion in the middle of a requirement and the later ones shift (`r3-2` becomes `r3-3`). The new item then collides with an id the proof file kept, and `sync --from` stops with an error saying the spec's ids shifted.
- Delete the first criterion and the one after it keeps its old id (`r3-2`) although the spec now implies `r3-1`. `sync --from` prints a warning for each such criterion; tests keep using the old id.

Either way, to adopt the spec's ids, delete the proof file, run `sync` again and re-tag the tests. A text change under an
unchanged id is reported by `--check` as drift. Formats with ids you write yourself (`spec` with `[ID]`, Spec Kit `FR-001`)
do not have this problem; positional ones (EARS, Spec Kit scenarios, `spec` slugs of reworded text) do.

## `ears`

EARS acceptance criteria, as in `.kiro/specs/<name>/requirements.md`.

```md
### Requirement 3
#### Acceptance Criteria
1. WHEN a member submits the form THEN the system SHALL save it
2. IF the email is invalid THEN the system SHALL show an error
```

- A criterion is a list item or a plain line that starts with `WHEN`, `WHILE`, `IF`, `WHERE` or `THE` and contains `SHALL` (any case). A wrapped item continues on indented lines.
- A heading or plain line `Requirement <n>` (the number must contain a digit; `: title` may follow) starts a requirement. Ids are `r<n>-<k>` with `k` the position among that requirement's criteria: `r3-1`, `r3-2`. Criteria before the first requirement are `ac-1`, `ac-2`.

## `openspec`

OpenSpec delta specs (and the base specs they change).

```md
## ADDED Requirements
### Requirement: Session expiry
#### Scenario: Idle session
- **WHEN** a session is idle for 30 minutes
- **THEN** the session is closed
```

- One criterion per `#### Scenario: <name>`. The id is the requirement name and the scenario name slugged (`session-expiry-idle-session`). The text is the scenario name, then its `GIVEN` / `WHEN` / `THEN` / `AND` / `BUT` bullets.
- For compatibility, an existing named `### Scenario:` directly under a `### Requirement:` still imports with the same ID. Use the standard `#### Scenario:` heading in new OpenSpec files.
- Scenarios under `## REMOVED` or `## RENAMED` headings are skipped. The requirement statement itself ("The system SHALL ...") is not a criterion; only scenarios are.

## `speckit`

A Spec Kit feature spec.

```md
### User Story 1 - Sign in (Priority: P1)
1. **Given** a member, **When** they sign in, **Then** they see the dashboard
- **FR-001**: System MUST let a member sign in
```

- Each `FR-<id>` line is a criterion with id `fr-001`. Each list item that starts with Given and has a When and a Then is a criterion, `us<story>-<k>` by its position in its `User Story <n>` section (`us1-2`); outside any story it is `as-1`, `as-2`.
- Success criteria (`SC-001`), edge cases and `[NEEDS CLARIFICATION]` markers are not interpreted (the marker stays in the text).

## `spec`

A plain `SPEC.md` convention. Headings group requirements by area; a requirement is a list item
(bullet, numbered or checkbox) that contains `MUST` or `SHALL` as a word, in any case.

```md
## Login
- [LOGIN-1] A member MUST be able to sign in with an email and a password.
- [LOGIN-2]: The system SHALL lock an account after five failed attempts.
- Passwords must never be written to a log.
```

- A bracketed id at the start of the item (optional colon after it) is the stable id, lower-cased: `login-1`. Without one the id is a slug of the text, cut at 48 characters. The slug follows the wording, so give an item a bracketed id when you expect to reword it. Two items whose first 48 characters slug alike are a duplicate-id error.
- Plain paragraphs are never requirements, and the area headings are not part of the id. Lower-case "must" in an ordinary list item counts, so keep notes out of lists or reword them.

## Review omissions before syncing

Every spec import, including `--check`, reports how many criteria the adapter found and how many
blocks were skipped or unrecognized. Look on standard error for the source line and reason for
each omission. A deliberately skipped section is reported once, at its heading. The report does
not include a copy of the omitted text.

Use `--strict-import` with `--from` to exit with status 2 without writing the proof file if the
adapter detects unrecognized requirement blocks. Deliberately skipped sections do not cause a
strict failure. Supported criteria keep the same text and IDs as before, with or without this flag.

```sh
npx okproof sync --issue 142 --from ears --body-file requirements.md --strict-import
```

The diagnostic is based on visible syntax, not meaning. It looks for signals such as numbered
requirements missing criteria, malformed scenario syntax, or normative statements where the
selected adapter expects a list item. Fenced examples and comments are not candidates. A clean
summary is not proof that every intended requirement was imported; review the generated proof.

## What is not covered

- Only the layouts above. Setext headings (underlined with `===`), HTML, block quotes, tables, and requirements split across several list levels are not read; a nested bullet that is not indented as a continuation counts as its own item.
- Nothing is inferred from meaning. Requirements without recognizable syntax can be absent even in strict mode; inspect the generated proof before relying on it.
- Spec files are not validated against their tool's schema, and the tools' own task or status files are not read.
