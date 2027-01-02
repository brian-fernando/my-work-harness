# Test automation

A test is worth keeping if it fails when behavior breaks, passes when it does not, and shows the reason quickly.

## Design a test
- Name it after the behavior and condition: "rejects an expired approval", not "approve() works".
- Assert results that a caller can see: return value, stored state, emitted event, error. Assert calls to a mock only when the call is the behavior, such as sending a message.
- One reason to fail per test.
- Show the values that matter in the test. Hide the rest in a builder.
- For a defect, the test should fail on the old code for the reported reason.

## Keep it reliable
- Time: pass in a clock or use fake timers. Wait for a condition, never for a fixed delay.
- State: a fresh database, temporary folder and port for each test. Restore environment variables and globals.
- Order: no test relies on another. Sort results, or compare them as sets, when order is not promised.
- Outside systems: replace them at the edge of your own code, and keep one check of the real format.
- Cleanup: close servers, handles and processes even after a failure. Windows refuses to delete files that are still open.

## Spot tests that cannot fail
- A promise or async assertion without await.
- An assertion inside a catch block or callback that may never run.
- Expected values computed by the code under test.
- Everything mocked, so that only the mock is checked.
- Checks such as "is defined" where a value is known.
- Skipped or focused tests left behind.

## Typical mistakes
- Retries that hide a race. Fix the cause.
- Tests tied to private functions, which break on each refactor.
- Chasing a coverage figure. A line that ran is not a line that was checked.

## Hand over
For each test: behavior, level, file, setup, action, assertion, and the code change that would make it fail. For an unreliable test: the line, the cause, and the fix.
