# Prompt engineering

## Diagnose before rewriting
Start from an observed failure: the input, the output and what was wanted. Then find the cause:
- **Missing information**: the model could not know it. Add the fact or a way to look it up.
- **Conflict**: two instructions disagree. Remove one, or say which wins and when.
- **Ambiguity**: a careful new colleague would also ask. Define the term or the boundary.
- **Wrong place**: the rule needs code, a schema or a permission. More wording will not make it reliable.
- **Too much at once**: split the task.

Read the whole text the model receives, including shared rules, tool descriptions and schemas. The cause is often outside the paragraph someone wants to change.

## Write
- Give the goal, the reason and what a finished result contains. A reason helps the model handle cases you did not list.
- Say what to do instead of only what to avoid.
- Replace vague words with a test. "Be concise" becomes "at most five findings, most serious first".
- State each rule once, where it applies. Repetition and capital letters can make a rule win where it should not.
- Use examples for format or fine distinctions. Vary them, because their length, order and wording get copied. Include a case where the right answer is "nothing found".
- Mark pasted data clearly and put it apart from instructions.
- Describe a tool by when to use it, when not to, and what it returns.
- Give a way out: what to do if the input is missing or the task does not apply. Without one, models tend to fill the gap.

## Change safely
Make one kind of change at a time. Compare the old and new text on the same inputs, including some that already worked. Delete lines that no case needs. A patch for every single failure grows into a contradictory prompt.

## Hand over
The failure and its cause, the exact old and new text, why each change should help, what might get worse, and the inputs to compare. Until they are run, the improvement is a hypothesis.
