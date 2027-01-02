# Test strategy

Decide where a fault would hurt, then place the cheapest check that would catch it.

## Rank the risk
Score each behavior by impact (lost data, security, money, blocked users) and likelihood (recently changed, complex, many callers, concurrency, outside systems). Cover high impact even when the likelihood is low. Commit titles can show areas that were fixed again and again.

## Choose the level
- Unit: rules, calculations, parsing, state changes. Use it when the logic can be called without a real dependency.
- Integration: queries, file access, process calls, serialization, permissions. Use a real database or file system where it is cheap, because a mock repeats your own assumption.
- End to end: a few journeys that must never break. Not for variants.
- Manual: judgment about look and wording, or a one-off check that costs more to automate.

If a fault can be caught at two levels, choose the lower one. Test the connection between parts once, not for every variant.

## Find the cases
- Boundaries: zero, one, maximum, one over, empty, missing, duplicate.
- States: every allowed transition, and at least one forbidden one.
- Combined rules: a small decision table. Where there are many independent options, cover pairs, not all combinations.
- Failures: timeout, partial success, retry after success, cancel halfway, restart.
- Access: no permission, another user's data, expired session.
- Environment: paths, time zones, encodings, line endings.

## Typical mistakes
- Detailed happy path, one line for "error handling".
- Counting tests or coverage in place of naming protected behavior.
- "Works correctly" as an expected result. Give the observable value, message or state.
- No statement of what is left out.

## Hand over
For each behavior: risk, level, case, expected result, and whether a check exists already. Then the order of work, the exclusions with reasons, and the condition for stopping.
