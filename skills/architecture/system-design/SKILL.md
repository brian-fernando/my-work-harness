# System design

## Before you draw anything
Write down the few facts that shape the design: the operations that matter, the amount of data and its growth, who uses it at the same time, what must never be lost or leaked, and where it runs.

## Boundaries
Give each part one responsibility you can state without "and". Good boundaries hide a decision that is likely to change, such as a storage engine, a provider or a file format. Test a boundary with a likely change: how many parts would it touch?

- Each piece of data has one owner that writes it. Others ask the owner or read a copy they know may be old.
- Dependencies point from detail to policy, without cycles. Check the actual imports, not the diagram.
- A module in the same process is the default. A separate process needs a reason: isolation, separate scaling, or a different lifetime. It adds partial failure and versioning.

## Walk the failures
For each important operation, trace the steps and ask at every step: what if it stops here? Look for:
- two writes that must agree but are not in one transaction
- a retry that repeats an effect. Use a stable key to detect repeats.
- a check and a later use with a gap between them
- calls without a time limit, and queues without a size limit
- a restart in the middle of long work: what is resumed, repeated or abandoned?

## Keep it small
Name the simplest design that works, then justify each addition against it. Prefer choices that are cheap to reverse, and spend the effort on those that are not: stored data formats, public interfaces, trust boundaries.

## Typical mistakes
- One layer that only passes calls to the next.
- An abstraction with one implementation and no second in sight.
- A design for the final state with no path from today's.

## Hand over
Parts with responsibilities and owned data, the main flow step by step, failure behavior, what stays unchanged, and an order of work in which every step leaves the system usable.
