# Risk assessment

## Find the risks

Follow the change through the system and ask at each step what happens if it fails halfway, runs twice, or gets data nobody expected. Look first where damage is hard to undo:

- data that is deleted, overwritten or migrated
- sign-in, permissions, secrets and personal data
- interfaces that other code or people rely on
- steps that cannot be rolled back once released
- outside services: their limits, cost and downtime
- areas with no tests, or where recent commits keep fixing the same thing

Then ask the opposite: what goes wrong if the change is not made?

## Write each risk as a chain

Cause, event, effect. "The migration rewrites every order row, so a failure halfway leaves mixed formats and breaks invoices." "Database risk" gives nobody anything to do.

## Rate it

Use low, medium or high for likelihood and for impact, with the reason. Impact counts who is affected, whether it can be undone, and how soon anyone would notice. Silent damage outranks a loud crash of the same size. Rate likelihood from evidence in the project; without evidence, call it unknown.

## Decide

- High impact and not reversible: change the design, or put a proof first, such as a trial on copied data.
- Likely but easy to undo: accept it, with a way to notice and a way back.
- Unknown: name the cheapest check that would settle it.
- Low on both: leave it out.

A mitigation names an action, when it happens and what it reduces. "Be careful" and "test thoroughly" are not mitigations.

## Typical mistakes

- A long list that hides the one risk that matters.
- Rating everything medium.
- Listing a defect that already exists as a risk. That is a known issue.
- Forgetting the risk that the mitigation adds.

## Hand over

The few risks that could change a decision, worst first, each with its chain, rating, mitigation and what remains afterwards.
