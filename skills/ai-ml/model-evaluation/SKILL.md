# Model evaluation

An evaluation exists to support a decision: release, change or stop. Write that decision down first, and the result that would lead to each outcome.

## Build the case set
- Take cases from real use where possible. Cover common inputs, known failures, edge cases, and inputs where the right answer is "I don't know" or a refusal.
- Label each case with its group. An average can hide a group that fails completely.
- Keep a set apart that nobody uses while tuning. Once a prompt was adjusted to a case, that case only guards against regressions.
- Check for leaks: examples in the prompt must not also be test cases.

## Choose the measure
- Use exact checks in code where an answer can be verified: schema, number, label, citation found in the source.
- For classification, report precision and recall per class, not only accuracy. With 95% negatives, always answering "no" scores 95%.
- For free text, use a short rubric with yes or no questions. A model as judge needs a comparison with human labels first. Judges can favor longer answers and the first one shown, so swap the order.
- Weigh errors by harm. A wrong deletion and a clumsy sentence are not one point each.

## Judge the numbers
- Always compare with a baseline: the current behavior, a simple rule, or no feature.
- Small sets are noisy. At 50 cases and 80% correct, the 95% interval is roughly 11 points either way, so a gain of 3 points shows nothing.
- Compare two versions on the same cases and read the cases that changed.
- Run each case several times if output varies, and report the spread.
- Measure cost and the slow end of response times (p95) in the same run.

## Typical mistakes
- Setting the threshold after seeing the result.
- Testing the prompt alone while users get prompt, retrieval and validation together.
- Calling a handful of good demos an evaluation.

## Hand over
The decision, case groups with counts and sources, the measure per group, baseline, threshold, who labels, and what should trigger a new run: a changed model, prompt, tool or data source.
