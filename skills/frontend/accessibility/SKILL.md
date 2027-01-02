# Accessibility

Use WCAG 2.2 level AA as the reference, unless the project sets another. Judge by whether a person can finish the task, not by the number of rules met.

## What to look at, in this order
1. **Keyboard**: every action is reachable and works with Tab, Enter, Space and, in composite widgets, arrow keys. Click handlers on a `div` or `span` are the usual failure. Look for removed focus outlines.
2. **Focus**: opening a dialog moves focus into it, and closing returns it. When the focused element is removed, such as a deleted row, focus needs a defined place to go. In single-page apps, check what happens to focus when the page changes.
3. **Names**: each control has a name that makes sense alone. A placeholder is not a label. The visible label must be part of the accessible name, or voice control fails.
4. **Structure**: headings in order, landmarks, real lists and tables.
5. **Changes**: results, errors and live updates are announced. The live region must exist before its text changes. Group frequent ones.
6. **Forms**: errors are in text, tied to the field through `aria-describedby`, and say how to fix the value.
7. **Sight and motion**: text contrast is at least 4.5:1, or 3:1 for large text, control borders and icons. Compute it from the defined colors in every theme. Nothing relies on color alone. Content works at 400% zoom. Motion respects `prefers-reduced-motion`. Pointer targets are at least 24 by 24 CSS pixels, or well spaced.

## How to decide
Use the native element first. ARIA changes what is announced and adds no behavior, so a role without its keyboard handling is worse than none.

Rank by effect: blocks a task, makes it hard, or is an annoyance.

## Typical mistakes
- Disabling a focused button during a request, which can lose focus.
- `aria-label` on a plain `div`, where it is often ignored.

## Hand over
For each finding: who is affected, what they cannot do, where, the criterion and the fix. List separately what needs a manual check with a keyboard or a screen reader.
