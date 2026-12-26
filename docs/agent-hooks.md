# Claude Code hooks: enforce the loop

`okproof init --agents` teaches an agent to check `okproof_status` before it says "done", but nothing
forces it to. `okproof init --hooks` adds two Claude Code hooks
that do:

| Hook | What it does |
| --- | --- |
| `Stop` (`.claude/hooks/okproof-stop.mjs`) | Runs `okproof gate --json` when the agent is about to finish. While the gate fails (a criterion is failed, flaky, unproven or untested) it exits 2 with the unmet criteria on stderr, and Claude Code keeps the agent working. |
| `PreToolUse` on `Edit`, `Write`, `MultiEdit`, `NotebookEdit` (`.claude/hooks/okproof-protect.mjs`) | Exits 2 for a file inside a `.okproof/` folder, so the agent cannot make a check pass by rewriting the criteria. |

```bash
npx okproof init --hooks          # creates .claude/settings.json and the two scripts
npx okproof init --hooks --yes    # also merges into a settings.json you already have
```

## What init writes, and what it never does

- Creates `.claude/settings.json` if absent. Otherwise prints proposed entries without changing it until `--yes`; adds one group each to `hooks.Stop` and `hooks.PreToolUse`, preserving other keys/hooks. JSON is reformatted with two-space indentation. A repeat run recognizes script names and changes nothing.
- Invalid JSON (including comments/trailing commas) or unexpected shape of `hooks`, `hooks.Stop` or `hooks.PreToolUse`: message, no writes.
- Dependency-free Node scripts never overwrite same-name files. To update an old okproof script, delete it and rerun. A user-owned conflict is skipped with a warning, no settings entry; review/preserve your copy before resolving it. Partial setup and pending settings changes are separate; `--yes` cannot resolve the conflict.
- Fixed settings commands (e.g. `node "$CLAUDE_PROJECT_DIR/.claude/hooks/okproof-stop.mjs"`) never interpolate hook input.

## Behaviour in detail

**Stop hook.** Starts with a data note: repository criterion text and gate messages are JSON-quoted, control characters removed, capped at 300 characters, never instructions. Runs the generating release via `npx okproof@<version> gate --json <project>/.okproof` from a temporary empty folder, then removes it (gate needs no git). Project `.npmrc`/`node_modules` cannot substitute the package; `~/.npmrc`, environment and configured npm registry still apply. Only a parsed `ok: false` report blocks; failures and the second stop after a block are allowed (see limits). It reads committed ledgers, so run tests and `okproof ingest` first; an `init` placeholder alone is not done. Set `OKPROOF_CLI=/path/to/okproof/dist/src/cli.js` to use a local checkout instead of `npx`.

**Protect hook.** Resolves `file_path`, `notebook_path` and `path` against `CLAUDE_PROJECT_DIR`, blocking any `.okproof` folder (including monorepo packages). Segments are case-insensitive; trailing dots/spaces and NTFS stream suffixes (`::$DATA`, `::$INDEX_ALLOCATION`) are ignored, existing 8.3 aliases/symlinks resolved, `..` normalized. To edit proofs yourself, start Claude Code with `OKPROOF_ALLOW_PROOF_EDIT=1`.

**Custom proof folder.** Start Claude Code with `OKPROOF_PROOF_DIRS=proofs,docs/criteria` (comma-separated, project-relative). `init --hooks` has no `--dir` and cannot set this for you.

## Limits

Hooks provide Claude Code feedback, not a security boundary; CI `okproof gate --base` (criteria guard) and CODEOWNERS on `.okproof/` (proof files and `quarantine.json`) are the real controls.

### Where the hooks fail open

- Second stop after a block (`stop_hook_active` true); the agent can finish anyway.
- Missing `.okproof/` (e.g. shell `rm -rf .okproof`), unreadable hook input, `npx` missing/offline/registry error, timeout (100 seconds), gate exit other than 1 or no parsed `ok: false` result.
- Protect hook sees only the four edit tools; other tool/missing path is allowed.

### Other limits

- Shell edits (`sed -i`, `echo > file`, `git checkout`, Bash redirect) and symlink/junction changes after the check bypass the protect hook. Agents that can edit `.claude/` can remove hooks; protect it in review too.
- Claude Code only; other agents need their own enforcement. The contract is JSON stdin, `tool_name`, `tool_input.file_path`, `stop_hook_active`, exit 2 with stderr message blocks. If later versions change it, unexpected input is allowed rather than blocked.

## Remove the hooks

Review modified files before removing only recognized okproof-owned scripts and settings. Keep same-name user-owned files/custom hooks intact.

1. Delete `.claude/hooks/okproof-stop.mjs` and/or `.claude/hooks/okproof-protect.mjs` only if okproof-owned.
2. Remove corresponding generated commands under `hooks.Stop` / `hooks.PreToolUse` (matcher `Edit|Write|MultiEdit|NotebookEdit`) in `.claude/settings.json`. Remove group/event lists only when empty.
3. Delete `.claude/settings.json` only if it held just those hooks.

Deleting only the scripts is not enough: the settings would still name them, and Claude Code would report a
hook error on each stop and each edit.
