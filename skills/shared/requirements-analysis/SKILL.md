# Requirements analysis

## Method

1. Write the outcome in one sentence: who can do what afterwards that they cannot do now. If the request names a solution ("add a cache"), look for the problem behind it ("the list takes 6 seconds"). Keep the named solution unless the user is open to others.
2. Split the request into statements that can be checked one by one. Mark each as stated by the user, found in the project, or assumed.
3. Search the project for what already exists: similar features, conventions, documented decisions, and tests that describe current behavior. Half-built versions are common.
4. Walk through what requests usually leave out:
   - empty, very large, duplicate and invalid input
   - who may do it, and what others see
   - what happens on failure, on retry, and when two people act at once
   - existing data and existing users of the changed behavior
   - limits such as speed, volume, cost and supported platforms
   - what is explicitly not included
5. Sort each gap. Would different answers lead to different designs, or be costly to reverse? Then it is a question. Otherwise choose the usual answer and record it as an assumption.

## Acceptance criteria

Write a situation, an action and a visible result. "A wrong password shows one message that does not reveal whether the account exists" can be checked. "Login is secure" cannot. Include at least one failure case for each main behavior.

## Typical mistakes

- Asking for a preference that the project settles by convention.
- Treating two requests in one sentence as one, so that half gets lost.
- Resolving a contradiction silently. Show both statements and ask which one wins.
- Adding wanted-sounding features. Offer them as optional and keep them out of scope.

## Hand over

The outcome, scope and exclusions, checkable criteria, assumptions with their effect if wrong, and open questions ordered by how much depends on them.
