# Service design

Start from what can go wrong between two steps, not from the classes.

## Method
1. List the steps of the operation in order. Mark each one as a read, a local write or an effect outside the database.
2. After each step, ask what remains if the process stops there. If the answer is a state nobody can repair, change the order or the boundaries.
3. Put writes that must agree in one transaction. Keep network calls and other slow work out of it, because they hold locks.
4. A database write and an external effect cannot be atomic. Record the intent first, perform the effect, then record the result. A recovery step handles intents without a result.
5. Decide what a repeat does. Use a natural unique key or a caller-supplied key, enforced by a unique constraint. A lookup before the insert is not enough when two calls run together.
6. Give every external call a time limit. A timeout means "unknown", not "failed".
7. Retry only temporary failures of repeatable operations, with a maximum count, growing delays and some randomness. Retry in one layer only, because nested retries multiply.

## Errors
Separate three kinds: the caller's mistake, a temporary condition, and a defect. Each needs a different answer to the caller. Translate errors at the boundary and keep the original cause for the log.

## Typical mistakes
- Check, then act, with an await in between, while another request changes the state.
- An event or message sent before the transaction commits.
- A caught error that is logged and then treated as success.
- Lists, queues or parallel work without an upper limit.
- State kept in memory that a restart loses, while the code assumes it survives.
- Cancelling the caller's wait but not the work itself.

## Hand over
The ordered steps with transaction boundaries, the behavior on repeat, a table of failures with the caller's result, all limits, and the files to change.
