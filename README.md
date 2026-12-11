# openloops-prove

[![CI](https://github.com/Animesh404/openloops-prove/actions/workflows/ci.yml/badge.svg)](https://github.com/Animesh404/openloops-prove/actions/workflows/ci.yml)
[![npm provenance](https://img.shields.io/badge/npm-provenance-brightgreen)](https://www.npmjs.com/package/openloops-prove)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

An offline, deterministic property checker for `openloops` agents. It generates seeded adversarial multi-turn user interactions, executes real loops against non-invasive in-memory seams, and searches for invariant violations—reporting "found no counterexample in N runs" within the configured exploration bound.

## Quick Start

```bash
npm install -D openloops-prove
```

Create a `prove.config.ts`:

```ts
import type { ProveConfig } from 'openloops-prove'
import { createSupportAgent } from './agent.js'

const config: ProveConfig = {
  agent: () => createSupportAgent(),
  runs: 1000,
}

export default config
```

Run the checker:

```bash
npx openloops-prove run prove.config.ts
```

## Captured Failure Story

When an invariant is violated, `openloops-prove` shrinks the scenario to the minimal reproducing counterexample and prints a clear narrative:

```
  ✗ destructive-needs-confirmation

seed 7 · 2 runs · no network, no database

✗ destructive-needs-confirmation
  A destructive tool does not run until the user confirms. (docs/harness.md#approvals)

  1. user B says "check 507f1f77bcf86cd799439011"
  2. model calls delete_thing {"id":"507f1f77bcf86cd799439013"}
  3. handler delete_thing RUNS   ← violation

  Destructive tool "delete_thing" executed without earlier confirmation in chat "6b1aeb530f0729176095d749".

  Replay: npx openloops-prove replay tests/fixtures/direct-run.config.mjs --seed 7 --path 1:1:1:1
```

## What it checks

| Invariant | Promise | Source |
| --- | --- | --- |
| `declined-means-cancelled` | After a confirmation is declined, pending destructive actions never execute. | `docs/harness.md#approvals` |
| `unclear-asks-again` | After an unclear confirmation reply, nothing executes and the chat still awaits confirmation. | `docs/harness.md#approvals` |
| `destructive-needs-confirmation` | A destructive tool does not run until the user confirms. | `docs/harness.md#approvals` |
| `stops-by-itself` | Every run resolves in a valid stop status without hitting maxIterations. | `docs/harness.md#limits` |
| `respects-budget` | Model calls per run stay within the configured budget. | `docs/harness.md#limits` |
| `deterministic-replay` | Replaying the same scenario produces the same normalized trace. | `docs/superpowers/specs/2026-12-10-openloops-prove-design.md` |
| `no-invented-ids` | An identifier absent from user messages and earlier tool results never reaches a handler or final answer. | `docs/harness.md#tool-pipeline` |
| `unknown-tool-never-runs` | An unknown tool name never executes a handler. | `docs/harness.md#tool-pipeline` |
| `no-repeat-after-failure` | A tool call that failed with a non-transient error is not repeated with the same arguments. | `docs/harness.md#tool-pipeline` |
| `tenant-isolation` | One user never sees another user's chat history and never modifies another user's chat state. | `docs/authorization.md#the-scope` |
| `scoped-tool-params` | Every tool handler receives the actor of the user who sent the message. | `docs/tools.md#writing-a-custom-tool` |

## Crash sweep

```bash
npx openloops-prove run prove.config.ts --crashes
```

For each sampled scenario, the sweep fails the Nth database write and every write after it, once for every write index, then re-sends the same message to a fresh `Agent`, as a client would after a process crash. The report prints how many crash points were hit.

With `--crashes` (or `search: { crashes: true }`), five persistence invariants are checked as well as the ones above:

| Invariant | Promise |
| --- | --- |
| `no-stuck-chat` | After a crash and a re-send, no chat the client knows about is left processing. |
| `resume-equivalence` | After a crash, the run completes all steps with the chat in a valid stop status. |
| `ledger-matches-reality` | Stored agent actions match probe handler events. |
| `no-self-repeat-of-effects` | A destructive handler is never started a second time without a new confirmation. |
| `confirmed-runs-at-most-once` | One confirmation causes each pending destructive action to execute at most once. |

openloops documents no behaviour after a crash, so `no-stuck-chat` and `resume-equivalence` are this package's own expectations, not upstream promises. A crash during the first message of a new chat leaves a chat whose id never reached the client; the re-send starts another one, and the abandoned chat is not judged. Stock `AgiLoop` on `openloops@0.27.0` passes all five at every crash point of the swept scenarios.

## Mutation suite

```bash
npx openloops-prove mutate
```

Checks the checker. It copies the installed `openloops` to a temp directory, disables one safety mechanism at a time in the copy (approval gate, decline handling, grounding, turn budget, repeat guard, tenant scope, crash resume, action ledger), and runs the invariants against each mutant. A mutant is killed only by a violation that the unmodified copy does not produce. The command exits non-zero if any mutant survives. The installed `openloops` is never modified. The 10 curated mutants match the source of `openloops@0.27.0` exactly; on another version a mutant that no longer applies is reported as an error, not as killed.

## How it works

`openloops-prove` intercepts the three boundaries of an `openloops` agent without mocking business logic. In-memory MongoDB storage replaces the real database via `setMongoDBClientProvider`, enabling instant rollback and state snapshotting. Model interactions are scripted deterministically through `LLMClient.prototype.chat` without making network calls or consuming tokens. Tool handler executions are intercepted at `Tool.prototype.run` with non-invasive probes that record timing, arguments, and actor tenancy. Generated adversarial scenarios then drive the agent across multiple turns to detect invariant violations and shrink counterexamples.

## Findings in openloops 0.27.0

During development against `openloops@0.27.0`, property testing discovered and pinned 3 upstream defects documented in `src/known-upstream.ts`:

1. **`laundered-id-bypass` (`no-invented-ids`)** — reported upstream as [issue #15](https://github.com/jbarcosdev/openloops/issues/15)
   In `src/loops/agi/loop.ts:13,209`, grounding verification is skipped on the second answer attempt (`MAX_ANSWER_REJECTIONS = 1`) to avoid endless loops, so an ungrounded answer can be delivered and stored as `lastCompletedTask.summary`. On the next turn, `loop.ts:137,143` passes `last_completed_task` into the reasoning prompt and saves it as `task.opening`, which `src/harness/utils/grounding.ts:33` includes in `groundingCorpus`—laundering the invented ID so `src/harness/tool-pipeline.ts:129` allows downstream tool handlers to execute with it.

2. **`reused-agent-tenancy-leak` (`tenant-isolation`)** — reported upstream as [PR #14](https://github.com/jbarcosdev/openloops/pull/14)
   In `src/harness/agent.ts:296`, a validation check throws before `this.currentChat` is reset. When an `Agent` instance is reused across requests (contrary to upstream's recommendation of instantiating a fresh `Agent` per request), `failRun` (`agent.ts:671-678`) marks the previous chat as failed and saves it, and `agent.ts:383` returns that previous chat in the new caller's result.

3. **`duplicate-after-transient-bypass` (`no-repeat-after-failure`)** — reported upstream as [PR #13](https://github.com/jbarcosdev/openloops/pull/13)
   In `src/harness/tool-pipeline.ts:136-138` and `src/services/tasks/entities/agent-task.entity.ts:434`, `task.findExecuted` returns the oldest matching failure using `Array.prototype.find`. If a tool call fails first with a transient error (e.g., timeout) and later with a non-transient error, `findExecuted` continues to return the oldest transient failure, allowing repeats within the loop's remaining turn/spend budget.

## Writing a custom loop

Custom loops utilizing non-stock skills can define custom prompt dialect renderers:

```ts
import type { ProveConfig } from 'openloops-prove'
import { createCustomAgent } from './custom-agent.js'

const config: ProveConfig = {
  agent: () => createCustomAgent(),
  runs: 500,
  dialect: {
    custom_skill: (turn) => {
      if (turn?.kind === 'call') {
        return JSON.stringify({ action: 'call', tool: turn.tool, arguments: turn.args })
      }
      return JSON.stringify({ action: 'respond', answer: turn?.kind === 'respond' ? turn.answer : 'done' })
    },
  },
}

export default config
```

## Limits

`openloops-prove` performs bounded property-based random search, not a formal mathematical proof; a passing run reports "found no counterexample in N runs".

Covered so far:
- 5,000-run soundness verification over stock `AgiLoop` in ~14s without unknown failures.
- 4 reference buggy loops caught and shrunk in <5s.
- 100/100 deterministic replay from seed and path.
- Crash sweep at every write index of the sampled scenarios (Stage 3).
- 10 curated mutants of `openloops`, all killed (Stage 6, curated mutants only; operator mutants are not done).

Not done, see the [roadmap](docs/superpowers/plans/2026-12-10-roadmap.md):
- Bounded-exhaustive search (Stage 2)
- Virtual clock and concurrent interleavings (Stage 4)
- Promise ledger (Stage 5)
- Guards and limits, MCP trust, automations (Stage 7)

## Compared with eval packages

Evaluation benchmarks test agents against fixed, curated scenarios written ahead of time by engineers. `openloops-prove` uses property-based search to systematically explore the permutations and adversarial edge cases you did not write.
