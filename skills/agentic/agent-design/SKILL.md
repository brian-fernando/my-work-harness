# Agent design

## Is an agent needed?
Use plain code when the steps are known. Use one model call when the steps are fixed but one needs judgment. Use an agent when the next step depends on what the last one found. Add a second agent only for a real boundary: different permissions, independent review, or work that can run in parallel. Each handoff loses context.

## Define the job
State the job in one sentence with an end that can be checked. List what it does not do and who does that. If two agents could both claim a request, the boundary is unclear.

## Match tools and permissions
Make a table: duty, tool, permission. Remove a tool without a duty. A duty without a tool invites invented results, so drop the duty or name the missing tool.

Look at combinations, not only single tools. An agent that reads untrusted content, can see private data and can send data out can be steered into leaking it. Break one of the three.

Good tools have narrow inputs, bounded output and errors that say what to try next. Keep irreversible actions behind an approval that code enforces and that shows the exact action.

## Set limits and failure behavior
- Limit steps, tokens, cost and time in code.
- Say what happens at each limit: a partial result marked as partial is better than nothing.
- Retry temporary errors only. Repeating an action with side effects needs protection against doing it twice.
- Define when it asks a person, and what it does when input is missing.

## Typical mistakes
- A prompt that says "never do X" while the tool allows X.
- An agent that approves its own work, or a reviewer that sees only the author's summary.
- Claims such as "tests passed" taken from the agent instead of measured by the system.

## Hand over
The job and its boundaries, the table of duties, tools and permissions, limits with reasons, failure behavior, and five to ten trial requests. Include one out of scope, one with missing information and one with hostile text in a file.
