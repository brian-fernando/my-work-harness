# Query optimization

Work from how the database runs the query. Without a plan and row counts, advice is a hypothesis and should be labeled as one.

## Method
1. Get the exact query, its parameters, how often it runs and the table sizes. A fast query inside a loop is a common real cause.
2. Read the plan: EXPLAIN (ANALYZE, BUFFERS) in PostgreSQL, EXPLAIN QUERY PLAN in SQLite. ANALYZE executes the statement, so run a write inside a transaction that is rolled back.
3. Find the step that handles far more rows than it returns. In PostgreSQL, also compare estimated with actual rows. A large gap points to stale statistics or related columns.
4. Fix in this order: ask for less, rewrite the query, add or change an index, and only then cache or store derived data.

## Index rules
- Columns compared for equality come first, then the sort or range column. Columns after a range condition rarely narrow the search.
- An index on (a, b) also serves searches on a. A separate index on a is usually redundant.
- A function or type conversion on the column prevents normal index use. Rewrite the condition or index the expression.
- A partial index suits a small, often-read part, such as open items. The query has to contain a condition that implies the index condition.
- Every index slows down writes and takes space.

## Rewrites that often help
- Page by the last seen key instead of a large OFFSET, with a unique column to break ties.
- Replace one query per row with a join or one batched query.
- Aggregate before joining when the join multiplies rows.

## Typical mistakes
Testing with ten rows. Adding an index without naming its query. Changing the result while making it faster, especially with nulls, duplicates and order.

## Hand over
For each query: where it is, why it is slow, the new SQL or index, why the result stays the same, the cost for writes, and how to measure before and after.
