# Status reporting

## Read the records

Take the newest runs and events, and note the time of the newest entry: that is the age of the picture. Group runs by task, then by agent. The latest run decides the current state; earlier ones explain how it got there. If the list came back full, older work may be missing, so raise the limit or say where the view ends.

## Turn records into states

| Record | Say |
|---|---|
| needs-input, with no later run for the task | Waiting for the user, since its end time, with its recorded questions |
| approval requested, with no decision recorded | Waiting for approval |
| running | Working, since its start time |
| failed, blocked | Failed or blocked, with the recorded reason |
| stopped | Ended by a limit, a cancellation or a changed agent; the reason says which |
| interrupted | The harness stopped while the agent worked |
| completed | The agent handed in its report; whether it was accepted is a separate fact |
| nothing | Unknown, or idle if the view is complete |

A later success on the same task settles an earlier failure.

## Spot trouble

- A run far longer than other runs of the same command.
- The same reason twice in a row: another retry will probably fail too.
- A limit warning while the run is still going.
- Work that depends on something failed or waiting.

Give the cause only as the record states it. Put your own reading beside it as a guess, with a suggested next step.

## Typical mistakes

- Reading "no recent events" as "nothing is wrong".
- Calling the sum of a cut-off list the total.
- Inventing a percentage, or a finish time nobody recorded.
- Shortening a question until the user can no longer answer it.

## Hand over

Waiting for the user, stuck or failed, in progress, done, next. Each entry has the task, the agent, the state and its age. Skip empty sections.
