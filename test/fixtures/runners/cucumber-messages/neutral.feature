Feature: Neutral arithmetic outcomes

  @okproof:155.pass
  Scenario: Arithmetic completes
    Given a passing arithmetic assertion

  @okproof:155.fail
  Scenario: Arithmetic fails
    Given a failing arithmetic assertion

  @okproof:155.skip
  Scenario: Arithmetic is unavailable
    Given an unavailable arithmetic step

  @okproof:155.retry @retry
  Scenario: Arithmetic recovers after a retry
    Given an arithmetic step that succeeds only on retry

  @okproof:155.rows
  Scenario Outline: Identical display scenarios
    Given the arithmetic input <input> is checked
    Examples:
      | input |
      | 1 |
      | 2 |

  @okproof:155.hook @hookfail
  Scenario: Arithmetic is not accepted after a failing hook
    Given a passing arithmetic assertion
