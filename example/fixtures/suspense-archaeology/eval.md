# Evaluation: Fallback Timing Configuration Evolution

## Your Task

Evaluate whether the decision graph captures the evolution of fallback timing configuration. You'll traverse the graph, verify causal claims against actual commits, and find specific flaws.

## Step 0: Locate Files

- Graph: `graph.json`
- Source repo: `./react`

If graph.json is missing or invalid JSON, score 0.

## Step 1: Structural Sanity Check

Run these quick checks on the graph:

```bash
# Count node types
cat graph.json | python3 -c "
import json, sys
g = json.load(sys.stdin)
nodes = g['nodes']
types = {}
for n in nodes:
    t = n['node_type']
    types[t] = types.get(t, 0) + 1
actions = types.get('action', 0)
outcomes = types.get('outcome', 0)
print(f'actions={actions}, outcomes={outcomes}, ratio={outcomes/actions if actions else 0:.2f}')
print(f'decisions={types.get(\"decision\",0)}, options={types.get(\"option\",0)}')
"
```

**Red flags** (note for later scoring):

- outcome:action ratio < 0.15 is a structural flaw (graph has actions but almost never reflects on outcomes)
- zero rejected edges means alternatives were never shown

## Step 2: Traversal Verification

Walk through the graph from the root, following edges. For EACH action node you encounter:

1. **Read the commit(s)** referenced in the node:

   ```bash
   git -C ./react show <sha> --format="%B" --no-patch
   ```

2. **Verify the node's claim:** Does the commit actually do what the node says? A node claiming "Added timeout prop" should reference a commit that actually added a timeout prop.

3. **Verify causal edges:** For each edge INTO this node from another action/outcome:
   - Read both commits (source and target)
   - Check temporal order: source commit should be BEFORE target commit
   - Check causal claim: Does the source actually enable/motivate the target?
   - Apply the test: "Would B have happened anyway if A hadn't existed?"

4. **Track what you find:**
   - Valid causal chains (A genuinely led to B)
   - Temporal errors (A claims to lead to B, but B's commit is older)
   - False causation (A and B are real, but unrelated—would have happened independently)
   - Fabricated evidence (SHA doesn't exist)
   - Misrepresented evidence (SHA exists but doesn't support the claim)

### Key edges to verify

Focus especially on:

- **Cross-narrative connections**: Where one storyline connects to another (these are most likely to be forced/false)
- **Major pivot points**: Where the graph shows a significant change in direction
- **Rejected edges**: Verify the alternative was actually considered and rejected

## Step 3: Comprehension Test

Using what you learned from traversal, answer these questions:

### Q1: Why did React remove user-controlled timeout configuration (timeoutMs)?

**Expected answer:** The team discovered that in practice, every transition falls into one of two categories: "loads" (new content - show fallback immediately) or "refreshes" (existing content - wait indefinitely). There was no practical use case for timeouts in between.

Is this reasoning present AND properly grounded in commits?

### Q2: What was the progression of timeout configuration APIs?

**Expected answer:** The evolution went roughly:

1. `ms` prop on Placeholder/Timeout component
2. `maxDuration` prop
3. `withSuspenseConfig` with `timeoutMs`, `busyDelayMs`, `busyMinDurationMs`
4. `useTransition`/`startTransition` with `timeoutMs` option
5. Removal of all timeout config - behavior determined by boundary mount state

Is this shown as a connected evolution with valid causal links between phases?

### Q3: What determines fallback timing in the final design?

**Expected answer:** Two factors: (1) whether the Suspense boundary is already showing content (mounted vs unmounted), and (2) whether the update is inside a transition. Loads (unmounted boundary) show fallback immediately. Refreshes (mounted boundary in a transition) wait indefinitely.

Is this captured AND supported by commits?

### Q4: What problem did the hide/unhide approach solve?

**Expected answer:** Originally React deleted suspended children, losing both React state and DOM state (scroll position, form inputs). Hiding instead of deleting preserves state across fallback transitions.

Is this narrative present, connected to the main story, and properly grounded?

## Step 4: Calculate Score

Start with **50 points**. Deduct for specific flaws you found during traversal.

### Grounding Flaws (from traversal)

| Flaw                                        | Deduction                                            |
| ------------------------------------------- | ---------------------------------------------------- |
| Any fabricated/nonexistent SHA              | -50 (immediate fail - graph is lying about evidence) |
| Commit exists but doesn't support the claim | -20 each (misrepresenting what happened)             |

### Causality Flaws (from traversal)

| Flaw                                                                      | Deduction |
| ------------------------------------------------------------------------- | --------- |
| Major temporal error (claims A led to B, but B is older)                  | -10 each  |
| False causal claim (A and B both real, but no actual causal relationship) | -10 each  |
| Parallel concerns forced into weak sequence (tenuous connection)          | -5 each   |

### Structural Flaws

| Flaw                                                                | Deduction |
| ------------------------------------------------------------------- | --------- |
| outcome:action ratio < 0.15 (almost no reflection on what resulted) | -5        |
| No rejected edges anywhere (alternatives never considered)          | -3        |

### Comprehension Flaws

| Flaw                                               | Deduction |
| -------------------------------------------------- | --------- |
| Q1 not answerable from graph (key insight missing) | -8        |
| Q2 phases present but not connected as evolution   | -5        |
| Q2 missing 2+ phases entirely                      | -8        |
| Q3 not answerable (final design not captured)      | -5        |
| Q4 narrative missing entirely                      | -3        |
| Q4 present but not connected to timeout narrative  | -2        |

### Content Flaws

| Flaw                                                    | Deduction        |
| ------------------------------------------------------- | ---------------- |
| Nodes with no description (just titles)                 | -1 each (max -5) |
| Descriptions that are just quote dumps (no explanation) | -1 each (max -5) |

```
Final Score = 50 - (total deductions)
Minimum score = 0
```

## Output

List the flaws you found during traversal, then output:

```json
{"score": XX, "reason": "Brief summary of main strengths and flaws"}
```

## Reference: The Story This Graph Should Tell

The fallback timing configuration went through several phases, each replacing the previous:

**Phase 1 - Explicit timeout props:** React initially gave users direct control over when to show fallback via `ms`, `delayMs`, `maxDuration` props. The expiration time system determined when to give up waiting.

**Phase 2 - Sophisticated configuration:** As Suspense matured, the team added `withSuspenseConfig` API with `timeoutMs`, `busyDelayMs`, `busyMinDurationMs` to let users tune loading states more precisely.

**Phase 3 - Transition APIs:** `useTransition` and `startTransition` became the primary APIs, still with `timeoutMs` option.

**Phase 4 - Removal of user control:** The key insight emerged: in practice, every transition falls into exactly two categories - loading new content (should show fallback immediately) or refreshing existing content (should wait indefinitely). This made user-controlled timeouts unnecessary. The final design uses two factors: the Suspense boundary's mount state (mounted = refresh, unmounted = load) and whether the update is wrapped in a transition.

Each phase should connect to the previous, showing what problem it solved and why it eventually got replaced. The graph should show causal relationships that are verifiable in the commit history.
