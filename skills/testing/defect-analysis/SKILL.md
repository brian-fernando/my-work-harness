# Defect analysis

A cause is found when it explains every observation, including why the failure does not happen elsewhere.

## Method
1. Separate the facts from the reporter's interpretation. Write down expected, actual, exact message, when it began and how often it happens.
2. Find the place that produces the symptom by searching for a fixed part of the message. Leave out the variable parts.
3. Walk backwards from there. At each step ask which value or state was wrong, and where it came from. Stop at the first place where correct input became a wrong result.
4. Keep two or three candidate causes. For each, name an observation that it predicts and the others do not. Look for that observation first.
5. Look for commits near the start date whose titles touch the path. They are a lead, not proof, and a title does not show which files changed.
6. Search for the same pattern in other places.

## What the pattern suggests
- **Sometimes fails:** ordering, shared state, time limits, time zones or random data.
- **Fails on one machine:** versions, environment values, path separators, line endings or letter case in file names.
- **Fails after a while:** leaks, growing tables, expired credentials or full disks.
- **Fails only for some data:** nulls, encodings, size limits, or old rows written under earlier rules.
- **Fails only on the second run:** leftover state or an operation that is not safe to repeat.

## Typical mistakes
- Fixing where the error appears instead of where the bad value is created.
- Stopping at "the value was null" without asking why.
- Trusting an error message that a catch block rewrote.
- Adding a retry or a delay that only makes the failure rarer.

## Hand over
The chain from cause to symptom with files and lines, how certain it is, a minimal way to reproduce it, the fix at the cause, and a test that fails before the fix. If the cause is still open, give the remaining candidates and the one observation that would decide between them.
