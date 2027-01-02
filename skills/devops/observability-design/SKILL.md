# Observability

Start from the questions someone will ask during a failure: is it broken, for whom, since when, and what changed? Add only signals that answer them.

## Choose the signals
- Requests: rate, errors and duration. Use percentiles; an average hides the slow cases.
- Resources: use, queueing and errors for disk, memory and connections.
- Background work: age of the oldest waiting item, time of the last success, retries, items given up.
- Scheduled work: alert when the success signal is absent. A job that never starts logs no error.
- Costs and quotas: spending against the limit, where usage is billed.

## Design the logs
- Structured events with a stable name, time, level, version, duration, outcome, and an identifier that follows one request through all parts.
- Log at the boundary where an error is handled, once, with its cause. Logging at every layer hides the count.
- Leave out secrets, tokens, personal data and full request bodies. Filter at the logger, not at each call.
- Keep user and request identifiers in logs or traces. As metric labels they create too many series.

## Design health checks
- Liveness: should the process be restarted? Do not include dependencies, or one database fault restarts everything.
- Readiness: can it take work now? Include only what it cannot work without.

## Design alerts
- Alert on harm to users, or on a limit that will soon be reached. Causes belong on a dashboard.
- Each alert has a condition, a duration, a recipient and a first action. If there is no action, remove it.

## Typical mistakes
- Errors that are caught and dropped, so that no signal exists at all.
- Mixing expected refusals, such as invalid input, with faults.
- Recommending a monitoring platform where a log file and a status page would do.
- Logs without a retention limit, which fill the disk.

## Hand over
For each failure: the signal that reveals it, where it is produced, whether it exists today, the threshold and its basis, and the first action.
