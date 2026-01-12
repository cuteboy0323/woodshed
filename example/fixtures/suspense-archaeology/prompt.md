---
skills:
  - decision-graph
assets:
  - react
---

# Task: Build a Decision Graph for Suspense Fallbacks

Create a deciduous decision graph about how React decides when, whether, and for how long to show the fallback in Suspense.

## Scope

Look at decisions related to fallback behavior.

## Commit Range

Search commits in `./react/packages/react-reconciler` between **May 2018 and August 2020**.

Use: `git -C ./react log --oneline --after="2018-05-01" --before="2020-09-01" -- packages/react-reconciler/`

## Source Material

Use ONLY information from commits in the specified range.

**CRITICAL: Do not use your prior knowledge about React. Every node must be grounded in something you find in these commits.**

## Output

Use the `/decision-graph` skill to build the graph.

When complete, export with: `deciduous graph > graph.json`
