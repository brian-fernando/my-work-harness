# Frontend performance

## Name the kind of slowness
Each kind has different causes, so settle this first:
- **Slow to appear**: bundle size, requests in sequence, render-blocking files, slow server answers.
- **Slow to respond**: long work on the main thread, too much rendering per input.
- **Jumps around**: images without dimensions, content inserted above what is being read, late fonts.
- **Gets slower over time**: subscriptions, timers or lists that only grow.

For public pages, the usual targets at the 75th percentile are: largest content within 2.5 s, response to input within 200 ms, layout shift under 0.1. For a local or internal tool, ask what feels slow before applying them.

## What to look for in the code
- **Request chains**: a child starts loading only after its parent has loaded. Start independent requests together, or combine them on the server.
- **Refresh storms**: an event stream or timer that reloads everything for each event. Group bursts, and reload only what changed.
- **Imports**: a large library for one function, or a rarely opened screen in the first bundle. Split by route or by interaction.
- **Rendering**: state held too high, so each keystroke renders the page. Move state down before adding memoization. `memo` does nothing when a property is a new object or function each time, unless a compiler handles that.
- **Long lists**: limit or page on the server first. Virtualize only if people need all rows, since it breaks browser search and complicates accessibility.
- **Images**: size, format, dimensions, and lazy loading only below the first screen.

## How to decide
Estimate how often the code runs, multiplied by the cost of each run. Fix request order and the amount of data before render details. Source code shows causes, not durations, so give the measurement that would confirm each suspicion.

## Typical mistakes
- Memoizing everything.
- Measuring a development build.
- Hiding a slow request behind an animation.

## Hand over
For each finding: the kind of slowness, the cause with its location, when a person notices it, the fix, and how to measure before and after.
