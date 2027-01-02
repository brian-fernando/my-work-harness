# Deployment safety

Plan the way back before the way forward. A release is safe when a fault is noticed early, affects little and can be undone.

## Look at the change
- Sort it: code, configuration, schema, data, dependency, infrastructure. Each one is undone differently.
- Ask whether old and new versions can run together, and whether old code can read what new code writes: rows, queued messages, files, cached values, sessions.
- Find the point of no return, such as a dropped column, rewritten data or a message sent to users. Put it last, in its own release.

## Order the steps
- Schema: expand, migrate, contract. Add the new form, deploy code that handles both, backfill, switch reads, and remove the old form in a later release.
- Interfaces: release the provider before the consumer. Remove in the opposite order.
- Separate deploying from enabling when a flag is cheap. Name who removes the flag, and when.
- Widen exposure in steps if there are several users or instances. With a single instance, use a backup, a short planned stop and a quick check.

## Write the rollback
- State the trigger as a number or a visible fact, the person who decides, the steps and the expected duration.
- Redeploying the old version does not restore data. Say what happens to data written since the release.
- A backup counts only if a restore has been tried. Otherwise list it as a risk.
- If going back is impossible, say so and describe the fix-forward path.

## Typical mistakes
- "Revert the commit" as the whole rollback, although a migration ran.
- Several risky changes in one release, so that the cause is unclear.
- New configuration or secrets that are missing in the target environment.
- No waiting time after the release, or nobody watching.

## Hand over
Preconditions, ordered steps with a check after each, stop conditions, rollback, what to watch and for how long, and open decisions.
