# Technology evaluation

## Frame the choice
State the need without naming a product. Then list the real options, always including "change nothing" and "use what the project already has".

Split the criteria:
- **Must have**: an option that fails one is out. Say which one and stop analyzing it.
- **Compare on**: three to five criteria that separate the remaining options. Drop any on which they all score the same.

Set these before looking at the options in depth, so that the criteria do not grow around a favorite.

## Gather evidence
Look in the project first: runtime version, platform, existing dependencies, earlier decisions, and code that would have to change. For each claim about an option, note where it comes from: project file, supplied material or general knowledge. General knowledge about versions, prices, licenses and maintenance goes out of date, so mark it to be checked before the decision.

Look for what hurts later:
- cost of leaving: how far its types and formats spread into the code and stored data
- what it needs to run: services, memory, accounts, native builds on the target platform
- security history, transitive dependencies, install scripts
- license and number of active maintainers

## Decide
Give a recommendation, not only a table. Name the criterion that decided it, and what would change the answer. Weighted scores hide judgment in the weights, so use them only if the result survives a small change in the weights.

If the options are close, take the one that is easier to leave. If one unknown decides it, propose a small, time-limited trial with a question and a pass mark.

## Typical mistakes
- Comparing feature lists instead of the needs at hand.
- Comparing the best case of a new option with the known faults of the current one.
- Leaving out the cost of migration and of running two things at once.

## Hand over
The need, the excluded options with the reason, the comparison on the deciding criteria, the recommendation with its cost, and the facts still to be checked.
