# Model integration

Treat a model as a slow, paid, external service whose answers can be well formed and wrong.

## Decide whether to use one
Use a model when the input is open-ended and an imperfect answer is useful or can be checked cheaply. Use code when the rule can be written down, or when the result must be exact: sums, permissions, lookups. Or mix them: code narrows the options, the model picks or drafts, code checks.

## Check these parts
1. **Input.** Trace every field sent to the provider. Remove secrets and personal data the task does not need. Limit the size, and decide what is dropped when input is too long.
2. **Output.** Ask for a schema, then validate it in code. A schema proves shape, not truth, so also check that IDs exist, numbers are in range and quotes occur in the source.
3. **Trust.** Model output is untrusted input. Do not pass it unchecked into SQL, a shell, HTML or a permission decision. Text from users or documents can carry instructions.
4. **Failure.** Handle each case by itself: timeout, rate limit, refusal, cut-off answer, invalid output, provider outage. Retry only temporary errors, a few times, with growing delays. A lost answer may still be billed.
5. **Cost.** Estimate calls x (input tokens x input price + output tokens x output price), plus retries. In a tool loop the history is sent again on every step, so input usually dominates. Enforce a limit before the call, not after the bill.
6. **Cache.** Keep fixed text first and changing text last. A timestamp near the start can defeat prefix caching.
7. **Change.** Pin the model version and keep prompts in version control. A change to either needs a new evaluation.

## Typical mistakes
- Retries in both the client library and the application, which multiply.
- Logging full prompts that contain private data.
- Showing a fallback answer as if it were a normal one.

## Hand over
The input and output contract, a table of failures and responses, the cost estimate with its assumptions, and what to record per call: model, prompt version, tokens, duration and outcome.
