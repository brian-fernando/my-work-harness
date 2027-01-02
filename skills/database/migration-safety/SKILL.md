# Migration safety

Judge a migration against the data that exists, the code that is running and the moment it fails halfway.

## Method
1. Find out how migrations run: one transaction or several, who starts them, and whether old code runs at the same time.
2. For each statement, ask: does it remove or change data, which lock does it take, does it read or rewrite the whole table, and can it fail on existing rows?
3. Write the query that counts the rows which would break a new constraint.
4. Define the way back. Reversing the schema does not bring back dropped data. Only a backup or a kept copy does.

## Safe patterns
- **Rename or change type while code is running:** add the new column, write to both, fill old rows, switch reads, stop the old writes, and remove the old column in a later release.
- **New required column:** add it with a default, or add it nullable, fill it and then require it.
- **Large fill:** work in batches by key, and make it safe to repeat.
- **Drop:** first prove that nothing reads it, then drop it in a separate release.

## Engine details
- **PostgreSQL:** set a lock timeout, because a waiting ALTER blocks the queries behind it. CREATE INDEX CONCURRENTLY cannot run inside a transaction. Add constraints as NOT VALID, then validate them.
- **SQLite:** many changes need a table rebuild: create the new table, copy, drop the old one, rename the new one. Indexes and triggers are lost and must be created again. With foreign keys on, dropping a parent table deletes its rows first, which can fail or cascade. PRAGMA foreign_keys has no effect inside a transaction.

## Typical mistakes
Editing a migration that was already applied. INSERT ... SELECT without column names. A unique index on data with duplicates. Calling a backup a recovery plan when nobody has restored it.

## Hand over
A verdict, the risk of each statement, checks for before and after with the expected results, the release order and the recovery steps.
