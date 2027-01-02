# Data modeling

Make wrong states impossible to store. Code changes often and has several writers, while a constraint holds for all of them.

## Method
1. Write one sentence for each table: "One row is one ...". If the sentence needs "or", consider two tables.
2. List the rules in plain words, such as "an order has at most one open payment". Map each to a primary key, foreign key, unique, check or not-null constraint. Record the rules that only code can keep.
3. List the main reads and writes with their filters and sort order. Check that the model serves them.
4. Decide what happens to each row at the end: kept forever, archived or deleted. Choose the delete behavior of each foreign key on purpose.

## Decisions
- **Keys:** give a generated key to anything whose natural key can change. Keep the natural key unique as well.
- **Null:** allow it only with one clear meaning. Most databases let a unique constraint accept many nulls.
- **Conditional rules:** a partial unique index expresses "only one active row per owner".
- **Status:** use a constrained set of values. Columns that belong to one status need a check that ties them to it.
- **Money and time:** store money as integers in the smallest unit. Store moments in UTC in one format. Store a future local appointment with its time zone name.
- **History:** if the past must stay true, copy the value at that moment.
- **JSON:** fine for data that is stored and returned whole. Use columns for anything you filter, join or constrain.
- **Derived values:** store them only for a measured need, and name what keeps them correct.

## Engine differences
SQLite enforces foreign keys only when each connection turns them on, and column types only in STRICT tables. PostgreSQL and SQLite do not index the referencing column of a foreign key automatically.

## Hand over
Complete DDL, one sentence per table, the rule behind each constraint, the reads each index serves, and the rules left to code.
