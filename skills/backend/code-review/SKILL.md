# Code review

Find defects that will hurt someone. Everything else is secondary.

## Method
1. Write down in one sentence what the code is meant to do. Use the request, tests and names as sources.
2. Read the riskiest parts first: writes, deletions, permission checks, concurrency, money, time and parsing.
3. For a change, look at what was removed. Lost guards, error handling and tests are easy to miss.
4. Search for the callers of every changed signature, return value, default or error. The defect is often in a file that did not change.
5. Try concrete values: empty, one, many, duplicate, null, zero, negative, very large, non-ASCII. Then try two calls at once, and a failure halfway.
6. Look at the tests. Ask whether each one would fail if the new logic were wrong.

## Deciding what to report
Report a finding only if you can complete this sentence: "When X happens, the code does Y, but it should do Z." Then look for the guard, type or constraint that makes X impossible. If you find one, drop the finding. If you cannot settle it, name the fact that would.

Rank by harm multiplied by likelihood:
- **High:** data loss, a security hole, a wrong result or a crash in normal use.
- **Medium:** wrong behavior in a realistic edge case.
- **Low:** code that will mislead the next person who changes it.

Leave out formatting, personal preference and anything a linter reports. Report a repeated problem once, with all its places.

## Typical mistakes
- Claiming a missing check that sits one level up.
- Asking for handling of states that cannot occur.
- Proposing a rewrite where one line is enough.
- Stopping after the first serious finding.

## Hand over
For each finding: severity, file and line, trigger, effect and fix. Then say which parts were read closely, and which were only skimmed or not seen.
