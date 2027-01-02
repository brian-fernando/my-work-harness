# User interface design

## Start with the task
Write one sentence: who is here, what they want to finish, and what they need to know to do it. Put the information for that decision first and next to the action. Anything that serves neither goes further down, behind a disclosure, or out.

## Flow
List the steps from the trigger to the visible result. For each step note what the person knows, what they decide and what can go wrong. Remove steps that only collect what the system already knows. Then walk the other paths: cancel, go back, refresh, return tomorrow, lose permission, act on something that someone else has changed.

## States
Cover each one, or say why it cannot occur:
- **Loading**: the first load differs from a refresh. Keep old content visible during a refresh.
- **Empty**: nothing yet, nothing matches the filter and nothing left to do need different text.
- **Error**: what failed, whether any work was lost, and what to do now. Keep what the person typed.
- **Partial or stale**: some data is missing or old. Say which.
- **Busy and done**: prevent a second submit, and show the result where the person is looking.
- **Extremes**: one item, thousands of items, very long names, a narrow window.

## Actions
Use one primary action per screen. Label buttons with the verb and the object: "Delete branch", not "OK". Prefer undo to a confirmation. Where undo is impossible, the confirmation names the exact thing affected and the consequence. If an action is unavailable, say why near it.

## Typical mistakes
- The screen mirrors the database: every field, equal weight.
- Status is shown by color alone, or with internal code names.
- A message that disappears carries the only copy of an error.
- A new pattern does what an existing component already does.

## Hand over
The task sentence, the flow with its failure paths, each screen from top to bottom with exact wording, its states, and which existing components it uses.
