# Recipe: Robot Framework native xUnit to okproof

Use Node.js 22 or later and a Python environment. The tested runner is Robot
Framework 7.3.2; its native xUnit output is JUnit-compatible. This is not a
recipe for Robot's native JSON format.

## 1. Write requirements and tests

In a new project, activate a Python virtual environment, then run:

```bash
python -m pip install robotframework==7.3.2
npm init -y
npm install --save-dev --save-exact okproof@0.5.0
npx okproof init --issue 364 --title "Token behavior" --runner junit
```

Replace the placeholder in `.okproof/364.md` with:

```markdown
## #364 Token behavior
- [ ] {#upper} Converts mixed case input to uppercase
- [ ] {#trim} Trims surrounding whitespace
```

Create `test/tokens.robot`:

```robot
*** Settings ***
Library    String

*** Test Cases ***
Converts Mixed Case Input To Uppercase
    [Tags]    upper
    ${actual}=    Format Upper    bLuE
    Should Be Equal    ${actual}    BLUE

Trims Surrounding Whitespace
    [Tags]    trim
    ${actual}=    Format Trim    ${SPACE}${SPACE}blue${SPACE}${SPACE}
    Should Be Equal    ${actual}    blue

*** Keywords ***
Format Upper
    [Arguments]    ${input}
    ${result}=    Convert To Upper Case    ${input}
    RETURN    ${result}

Format Trim
    [Arguments]    ${input}
    ${result}=    Strip String    ${input}
    RETURN    ${result}
```

In a real project, exercise your actual application or keywords. To avoid
renaming existing test cases, create `.okproof/mapping.json` using the
case names actually present in the xUnit `testcase` elements (not the
suite or Robot's selection tags):

```json
{
  "364.upper": ["Converts Mixed Case Input To Uppercase"],
  "364.trim": ["Trims Surrounding Whitespace"]
}
```

Review the native XML and adjust the names if your reporter differs.
See [mapping files](../other-ways-to-attach.md) for more details.

## 2. Run the native report and gate it

```bash
robot --xunit junit.xml --output NONE --log NONE --report NONE test/tokens.robot
npx okproof gate --results junit.xml --require-issues 364
```

Both commands exit 0 for the complete sample under the CLI's compatibility
default (2/2 criteria met, E2). The tested native xUnit file has no per-test
assertion counts. A mapping attaches a claim, not assertion evidence. Under
strict assertions, the same report has unknown counts and both criteria
remain unproven:

```bash
npx okproof gate --results junit.xml --require-issues 364 --strict-assertions
```

Expect gate exit 1. Do not rely on Robot source lint or infer a runtime
assertion count from Robot keywords. The tested native xUnit file also
exposes no structured attempt history: a final pass alone cannot establish
that a test never retried. Preserve runner status and use a reporter that
preserves the evidence your project requires.

## 3. Check the negative controls

Omit the second case, then skip it explicitly, writing a fresh report
and running the gate after each command:

```bash
robot --exclude trim --xunit junit.xml --output NONE --log NONE --report NONE test/tokens.robot
npx okproof gate --results junit.xml --require-issues 364
robot --skip trim --xunit junit.xml --output NONE --log NONE --report NONE test/tokens.robot
npx okproof gate --results junit.xml --require-issues 364
```

Both runner commands exit 0; the gate exits 1: the omitted case leaves
`364.trim` untested, while the native skipped result makes it failed (not met). Now change the implementation of `Format Trim`
from `Strip String` to `Convert To Upper Case`. Keep the assertions and
requirements, run the full suite and gate again. Both exit 1, with
`364.trim` failed. Restore the implementation and rerun the full suite.

## 4. Keep CI exit statuses separate

For an existing project, scaffold a generic JUnit workflow with
`npx okproof init --issue 364 --title "Token behavior" --workflow --runner junit`.
Configure the project's Python setup and install the locked Robot dependency
before the test step. Replace the generic test command with:

```yaml
- name: Run Robot tests (xUnit)
  run: robot --xunit junit.xml --output NONE --log NONE --report NONE test/tokens.robot
```

Keep the separate okproof Action step with `if: ${{ !cancelled() }}` and
`results: junit.xml`; this lets the gate inspect results even after failed
tests. Do not mask either exit status. The Action enables strict assertions
by default; this count-less report alone will not pass that policy.
Use qualifying assertion evidence for a strict project, not an inferred
count or a weakened policy just to make the gate pass. Follow the normal
[GitHub Action setup](../github-action.md) for review and CI trust.
