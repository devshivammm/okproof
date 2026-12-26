# Stable ids by default

`okproof sync` and the MCP criterion-writing tool assign stable `{#slug}` IDs
to new criteria by default, so inserting or removing a line does not move those
tags. For a hand-written line without a `{#slug}`, the parser still uses its
position. Use `okproof check` to print the tag in either case.

- `okproof sync` writes `- [ ] {#member-select-theme} A member can select a theme` for a criterion it adds.
  Retained criteria that already have a stable ID keep it. Retained positional
  criteria can be renumbered when an earlier item is removed; review the warning
  and update the affected test tags. `okproof sync --positional-ids` (or
  `OKPROOF_POSITIONAL_IDS=1`) uses positional IDs for new criteria without an
  explicit slug.
- The `okproof_add_criterion` MCP tool writes a `{#slug}` id and returns the tag to use.
- `okproof migrate-ids [dir] [--tests <path|glob>] [--dry-run]` gives every positional criterion in the
  proof folder a slug and rewrites the matching `[okproof:<issue>.<n>]` tags (with or without a text
  hash) in the test files lint scans. An explicit `--tests` path or glob must select
  existing regular test files within the project root; incomplete scans or
  unsafe paths are refused before rewriting files. An explicitly selected
  proof directory can be separate from the project root. Preview the changes
  with `--dry-run`, then review the proof file and test tag changes together
  and have a code owner approve them. Preflight is not an atomic filesystem
  transaction; avoid concurrent edits during migration.
- With `--base`, the gate warns about a proof file the pull request changed that still has positional
  ids. `okproof gate --strict-ids` (or `OKPROOF_STRICT_IDS=1`) makes that a failure.

Migration note: slugs are derived from the criterion text once, at migration time. Rewording a
criterion later does not change its id. This is a minor-version change to the file format; old files
work unchanged.
