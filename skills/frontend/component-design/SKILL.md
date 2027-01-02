# Component design

## Look first
Find the shared components, the data-loading helper and the closest existing screen. Search for the visible text or the style classes of the thing you need.

## Boundaries
Split a component when its parts change for different reasons, when one part has its own state, or when it is used in a second place with the same meaning. Do not split because of length alone.

Extend a shared component when the new use fits its purpose. If it needs a third boolean property, pass content in as children or make a second component.

## State
For each value ask, in this order:
1. Can it be computed from other values? Then do not store it.
2. Does it belong to the server? Then there is one loaded copy. Load it again or replace it with the server's answer after a change.
3. Should it survive a refresh or be shareable as a link? Put it in the address.
4. Otherwise keep it in the lowest component that contains all its users.

Model exclusive situations as one value, such as `idle | saving | failed`, not as several booleans that can contradict each other.

## Effects and requests
Effects connect to something outside the component: a subscription, a timer, the document. They are not for computing values. Each needs a cleanup. For each request, check what happens when:
- a slow, older answer arrives after a newer one
- the component is gone, or shows another item
- the person clicks twice
- the request fails after the screen already showed success

## Typical mistakes
- Copying a property into state, which then goes stale.
- Using the array index as the key in a list that can be reordered.
- Defining a component inside another, which resets its state on each render.
- Showing "nothing here" while data is loading or has failed.

## Hand over
The component tree with new and reused parts marked, the owner of each piece of state, the properties of new components, and the behavior of each request when it is slow or fails.
