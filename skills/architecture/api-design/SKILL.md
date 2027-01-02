# Interface design

This applies to anything that other code depends on: a module's exports, an HTTP route, an event, a command, a file or a stored format.

## Start from the caller
Write two or three real calls before the definition, including one that fails. If the caller must know the order of calls, internal identifiers or the storage layout, the interface leaks.

## Make misuse hard
- Accept only valid combinations. Replace two related optional fields with one field that has named variants.
- Avoid boolean parameters that read as `true, false` at the call site. Use named options.
- Put units in names or types: `timeoutMs`, not `timeout`.
- Validate once, at the trust boundary.
- Reject unknown input fields where a typing error would be dangerous. Consumers of output should ignore fields they do not know.
- The safe behavior is the default.

## Settle these for each operation
- **Errors**: which ones a caller can act on, with a stable code for programs and a message for people. Separate "your input is wrong", "not allowed", "conflict" and "try again later".
- **Repeats**: whether calling twice is safe. If not, accept a key from the caller.
- **Concurrent changes**: last write wins, or a version check that reports a conflict.
- **Lists**: a maximum size, a stable order, and a cursor if items are added while someone reads.
- **Permission**: checked per object, not only per route.

## Changing it
Find every caller first. Adding an optional input or an output field is usually safe. Removing, renaming, tightening validation, changing a default or adding an enum value can break someone. For a breaking change: add the new form, move the callers, then remove the old one. Stored data and recorded events have callers in the past, so old entries must stay readable.

## Typical mistakes
- Returning internal records directly, so that storage changes become interface changes.
- Success status with an error inside.

## Hand over
Example calls, inputs and outputs with limits, errors and their meaning, repeat and concurrency behavior, affected callers, and the order of migration.
