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

- If `.claude/settings.json` does not exist, it is created. If it exists, init prints exactly which entries it
  would add and changes nothing until you re-run with `--yes`. It then adds one group under `hooks.Stop` and one
  under `hooks.PreToolUse` and keeps every other key and every hook of yours. The file is rewritten as JSON with
  two-space indentation, so a hand-formatted file is reformatted (its content is kept).
- Running it again changes nothing: an entry is recognised by its script name.
- If the settings file is not valid JSON (comments and trailing commas are not valid there either), or `hooks`,
  `hooks.Stop` or `hooks.PreToolUse` has an unexpected shape, init stops with a message and writes nothing at all.
- The scripts are plain Node with no dependencies. An existing script of the same name is never overwritten.
  If it is an okproof script from an earlier release, init keeps it and you can delete it and run init again to
  take the newer version. If it has other content, init keeps it, reports it as skipped with a warning, and does
  not add a settings entry for it. Review and preserve your copy before resolving the conflict and re-running. Partial setup is reported separately from
  a pending settings change; `--yes` does not resolve a conflicting script.
- The commands in the settings are fixed text (`node "$CLAUDE_PROJECT_DIR/.claude/hooks/okproof-stop.mjs"`).
  Nothing from the hook input is ever put into a command line.

## Behaviour in detail

**Stop hook.** The criterion text it prints is repository text, so it is quoted as data, not given as instructions: a data note comes first, each text is JSON-quoted with control characters removed and cut at 300 characters, and gate messages get the same treatment. It runs the pinned release (`npx okproof@<version> gate --json <project>/.okproof`, the version of the
okproof that wrote the script). `npx` runs from an empty temporary folder that is removed afterwards, not from
the project, so a project `.npmrc` or a local `node_modules` cannot change which okproof runs (the gate run uses no
git, so it does not need the project as its working directory). A user-level `~/.npmrc` and the environment still
apply to `npx`, and so does the npm registry you are configured for. It blocks only when the gate prints a report with `ok: false`. It allows the stop when it
is unsure: no `.okproof/` folder, unreadable hook input, `npx` missing or offline, a timeout (100 seconds), or
any other failure. It never blocks twice in a row: Claude Code sets `stop_hook_active` to true on the stop that
follows a block, and the script lets that one through. The gate reads the committed ledgers, so the agent must
run its tests and `okproof ingest` first; a repository that has only the placeholder proof file from
`okproof init` is "not done" until the placeholder is replaced.

Set `OKPROOF_CLI=/path/to/okproof/dist/src/cli.js` to run a local checkout instead of `npx`.

**Protect hook.** It resolves the path against `CLAUDE_PROJECT_DIR` and blocks any path that has a folder named
`.okproof` in it (also inside a package of a monorepo). It reads `file_path`, `notebook_path` and `path` from the
tool input. It compares segments case-insensitively, ignores trailing dots and spaces on a segment and NTFS stream
suffixes (`::$DATA`, `::$INDEX_ALLOCATION`), resolves 8.3 short names and symbolic links in the part of the path
that exists, and normalises `..`. To edit a proof file yourself, start Claude Code with
`OKPROOF_ALLOW_PROOF_EDIT=1` in the environment.

**Custom proof folder.** If you keep proof files somewhere other than `.okproof/`, set
`OKPROOF_PROOF_DIRS=proofs,docs/criteria` (comma-separated, relative to the project root) in the environment that
starts Claude Code, and those folders are protected as well. `okproof init --hooks` has no `--dir` option, so it
does not write this variable for you.

## Limits

These hooks raise the cost of skipping the check; they are not a security boundary.

### Where the hooks fail open

An agent can trigger every one of these, on purpose or by accident:

- The second stop attempt after one block. Claude Code sets `stop_hook_active` on it and the Stop hook always lets
  it through, so the agent can ignore the first block and finish.
- Deleting the proof folder through a shell (`rm -rf .okproof`). With no `.okproof/` folder the Stop hook has
  nothing to enforce and allows.
- `npx` failing or timing out (no network, a registry error, 100 seconds), or the gate exiting with anything other
  than 1. Only a parsed report with `ok: false` blocks.
- Unreadable hook input, another tool, or a missing path in the protect hook.

So the hooks give prompt feedback inside Claude Code; they do not enforce anything. CI (`okproof gate --base`, the
criteria guard) and CODEOWNERS on `.okproof/` (the proof files and `quarantine.json`) are the real control.

### Other limits

- The protect hook covers only the four edit tools. A shell command (`sed -i`, `echo > file`, `git checkout`,
  a Bash redirect) can still change `.okproof/`, and a symbolic link or junction made after the check (or through a
  shell) is not seen. Keep `.okproof/` under CODEOWNERS, and keep
  the CI gate (`okproof gate --base`, the criteria guard) as the real check.
- An agent that may edit `.claude/` can remove the hooks. Protect that folder in review too.
- The hooks only run in Claude Code. Other agents need their own enforcement; the CI gate covers all of them.
- The hook contract used here (hook input as JSON on stdin; `tool_name` and `tool_input.file_path`;
  `stop_hook_active`; exit code 2 with a message on stderr blocks) is Claude Code's documented one at the time of
  writing. If a later version changes it, the scripts are written to allow rather than block when the input is not
  what they expect.

## Remove the hooks

These steps apply only to files and settings entries generated by okproof that are still recognized as its own.
Leave same-name user-owned scripts and custom settings intact; review modified files before removing anything.

1. Delete only the okproof-owned script(s): `.claude/hooks/okproof-stop.mjs` and/or `.claude/hooks/okproof-protect.mjs`.
2. In `.claude/settings.json`, remove only the corresponding generated command entries under
   `hooks.Stop` and `hooks.PreToolUse` (matcher `Edit|Write|MultiEdit|NotebookEdit`). Remove a group or event list only
   if it is now empty. Leave your own hooks and settings alone.
3. If `.claude/settings.json` only held those hooks, delete the file.

Deleting only the scripts is not enough: the settings would still name them, and Claude Code would report a
hook error on each stop and each edit.
