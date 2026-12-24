# Recipe: Lua/Busted native JUnit to okproof

Use Node.js 22 or later with Lua and Busted installed. The tested producer is
Lua 5.4.7 with Busted 2.2.0. Busted's built-in JUnit reporter needs no adapter.

```bash
lua -v
busted --version
npm init -y
npm install --save-dev --save-exact okproof@0.5.0
npx okproof init --issue 367 --title "Token behavior" --runner junit
```

Replace the placeholder in `.okproof/367.md`:

```markdown
## #367 Token behavior
- [ ] {#split} Splits comma separated tokens in order
- [ ] {#trim} Trims surrounding whitespace
```

Create this small implementation and its tests. Use your actual code in
an existing project.

```lua
-- tokens.lua
local M = {}
function M.split(value)
  local left, right = value:match("^([^,]+),([^,]+)$")
  return {left, right}
end
function M.trim(value)
  return (value:gsub("^%s+", ""):gsub("%s+$", ""))
end
return M
```

```lua
-- spec/tokens_spec.lua
local tokens = require("tokens")
describe("token behavior", function()
  it("splits comma separated tokens in order", function()
    assert.same({"blue", "green"}, tokens.split("blue,green"))
  end)
  it("trims surrounding whitespace", function()
    assert.equal("blue", tokens.trim("  blue  "))
  end)
end)
```

Use the exact observed JUnit `testcase` names in `.okproof/mapping.json`
(the reporter includes the describe prefix):

```json
{
  "367.split": ["token behavior splits comma separated tokens in order"],
  "367.trim": ["token behavior trims surrounding whitespace"]
}
```

## Run and check

From a POSIX shell, run the native reporter and then the gate:

```bash
busted --output junit spec/tokens_spec.lua > junit.xml
npx okproof gate --results junit.xml --require-issues 367
```

Both exit 0 for the complete sample under the CLI's compatibility default
(2/2 criteria met, E2). Inspect the actual XML names and use the
[mapping guide](../other-ways-to-attach.md) if they differ.

The tested native XML has no per-test assertion counts. Mapping a test title
does not establish assertion evidence. The same report in strict mode is
unproven; the gate exits 1:

```bash
npx okproof gate --results junit.xml --require-issues 367 --strict-assertions
```

Do not infer assertion counts or retry history from a final pass. Do not rely
on source lint for Lua/Busted in this recipe.

To check a missing result, select only the first case:

```bash
busted --output junit --filter 'splits comma separated tokens in order' spec/tokens_spec.lua > junit.xml
npx okproof gate --results junit.xml --require-issues 367
```

The runner exits 0 and the gate exits 1 (the trim criterion is untested).
Change the second test's `it` to `pending` and run the full native command
and gate again. The runner exits 0 but the native skipped result is not
proof; the gate exits 1 (failed criterion). This reporter uses a `skip`
summary attribute and a per-case `<skipped>` element; do not infer cases
that were not reported. Restore `it`, then change `M.trim` to return
`value` unchanged without changing the assertions. The full runner and gate
both exit 1; the trim criterion is failed. Restore the implementation and
rerun the complete suite.

## In CI

After creating the proof, scaffold a generic JUnit workflow with
`npx okproof init --issue 367 --title "Token behavior" --workflow --runner junit`.
Configure your Lua installation and Busted dependencies before replacing the
generic test step with:

```yaml
- name: Run Busted tests (JUnit)
  run: busted --output junit spec/tokens_spec.lua > junit.xml
```

Keep the separate okproof Action step, its `if: ${{ !cancelled() }}`
condition and `results: junit.xml`. Do not mask the runner or gate exit
status. The Action enables strict assertions by default, so this count-less
report alone is not sufficient for a strict project. Use qualifying evidence,
not invented counts or a weakened policy just to pass. See the normal
[GitHub Action setup](../github-action.md) for CI trust.
