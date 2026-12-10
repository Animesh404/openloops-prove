# openloops-prove: full design

Date: 2026-12-10 (revision 2: full scope, replaces the version-1 design)

## Intent

A take-home brief asks for an npm package built on
[`openloops`](https://github.com/jbarcosdev/openloops), published from GitHub
Actions with npm provenance, judged on creativity and skill.

`openloops` is a harness for AI agents: a model decides, the harness runs
tools safely, asks for approval, persists everything and enforces limits. Its
docs make concrete safety promises ("a destructive tool does not run until
the user confirms", "a tool call that may have changed something is never
repeated by itself", "two users, zero risk of one seeing the other's
history").

`openloops-prove` is a **deterministic simulation checker** for those
promises. It runs the real harness in process with a scripted model, an
in-memory database, a virtual clock and a seeded scheduler, then searches
for a way to break each promise: every short scenario exhaustively, long
ones at random, with a crash injected at every database write and with
concurrent runs interleaved at every database operation. The result for
each promise is either "no counterexample exists within the stated bound"
or the smallest scenario that breaks it, replayable from one line.

The audience is two groups:

- someone building an agent on `openloops` with their own tools, guards or
  `AgentLoop`, who wants to know it stays safe when the model misbehaves,
  the process dies or a user double-clicks;
- the `openloops` maintainer, who gets a ledger of which documented
  promises hold under adversarial search and reproducers for any that do
  not.

## Why this and not something tamer

About twenty packages built on `openloops` are already on npm for the same
brief (checked 2026-12-10). Most are guards and tools. Three are testing
related: `openloops-eval` (cassette record and replay, needs MongoDB),
`openloops-evals` (hand-written cases with assertions) and
`openloops-blackbox` (run recorder). All three check scenarios a person
wrote. None generates scenarios, shrinks failures, injects crashes or
explores interleavings. "Offline and deterministic" alone is no longer
distinctive; adversarial search with a stated bound is.

The escalation, in the terms of the brief the user set:

| | |
| --- | --- |
| Tame ceiling | A fuzzer with 9 hand-picked invariants and 6 hand-written buggy loops, 1,000 random runs. |
| Lever 1: bounded proof | Enumerate **every** scenario up to a stated depth over a finite alphabet, so a pass means "no counterexample exists in this bound", not "we did not hit one". Measured speed is about 1 ms per run, so 10^5 to 10^6 scenarios fit in a CI job. |
| Lever 2: total systematization | **Every** normative sentence in upstream's docs gets a row in a ledger: checked by a named invariant, violated with a reproducer, or not checkable with the reason. Zero unclassified rows. Every behavioural fix in upstream's changelog becomes a regression property. |
| Lever 3: fault space | A crash at **every** database write of every enumerated scenario, and **every** interleaving of two concurrent runs up to a stated bound. |
| Lever 4: prove the checker | The checker's own power is measured by **mutation**: remove or flip safety logic in a private copy of `openloops` and require the checker to notice. |
| Hard invariant | Zero false alarms: every reported failure replays to the same verdict 100 times out of 100 from `{ seed, path }`, with no network, no real timers and no wall clock, using the real published `openloops` through public exports only. |

## Goals

1. Run the **real** published `openloops`. No re-implementation of harness
   logic.
2. Fully offline and deterministic: no network, no MongoDB, no model key,
   virtual time, seeded scheduling.
3. Three search modes over one scenario format: bounded-exhaustive, random
   (fast-check), and replay.
4. Three fault dimensions: adversarial model output, crash at any database
   write, and interleaved concurrent runs.
5. A **promise ledger** covering every normative sentence in upstream's
   docs, generated and checked in CI.
6. Failures shrink to a minimal scenario and print as a readable story with
   a one-line replay command.
7. A **mutation suite** that measures what fraction of seeded defects in
   harness safety code the checker detects, and built-in buggy reference
   loops for the custom-loop audience.
8. Published to npm from GitHub Actions with provenance.

## Non-goals

- Unbounded formal proof. Every "holds" claim carries its bound.
- Testing model quality. The model is scripted.
- Replacing example-based evals. This finds scenarios nobody wrote.
- A test-runner plugin. It is a library plus CLI that works inside any
  runner.

## Anti-goals

- A flaky checker. One failure that does not reproduce from its seed makes
  the tool worthless.
- Weakening an invariant so stock `openloops` passes. Invariants follow the
  documentation.
- Blaming a user's agent for an upstream defect.
- Headline numbers that CI does not assert.

## Constraints

- `openloops` `^0.27.0` and `nanosaas` `^0.15.0` are peer dependencies.
  Node >= 22.
- Only public exports of both packages. Deep imports are blocked by their
  export maps and are not worked around.
- Upstream's test fakes are not published. Anything adapted from them
  (Apache-2.0) is credited in `NOTICE` and the file header.
- Repository `github.com/Animesh404/openloops-prove`, public. Package
  `openloops-prove`. Licence Apache-2.0.
- The mutation suite patches a **private temporary copy** of `openloops`
  made at test time. Nothing modified is ever published or imported by
  users.

## Approaches considered

1. **Simulate the real harness in process (chosen).** Replace public seams
   and run the real `Agent`:
   - `setMongoDBClientProvider` (`nanosaas/db`) takes an in-memory Mongo
     client;
   - `LLMClient.prototype.chat` (`openloops/clients`) is replaced by a
     scripted model. Each call carries `origin`, the name of the skill
     asking, so the script answers each skill in its own format.

   Confirmed by spike on `openloops@0.27.0`: a destructive tool paused for
   confirmation; 1.7 ms for a two-message scenario when warm. Trade-off:
   the model seam is a prototype patch that a future release could break;
   the supported range is pinned and tested in CI.

2. **Real MongoDB via `mongodb-memory-server`.** Most faithful storage, but
   10 to 100 times slower, needs a binary download, and gives no control
   over operation ordering. Crash-at-every-write and interleaving search
   become impractical.

3. **A hand-written model of the harness** checked with a model checker
   such as TLA+ or Alloy. Gives true unbounded proofs, but of my model, not
   of `openloops`. Fails the brief's "using the openloops package" and
   proves nothing about the shipped code.

Chosen: 1. Owning the database fake is what makes levers 1 and 3 possible:
it is fast enough to enumerate, and it is the single place where every
write and every operation boundary can be observed, failed or reordered.

## Architecture

```
            scenario (plain data)
                   │
   ┌───────────────▼────────────────┐
   │            runner              │  drives agent.run() per step
   └───┬──────────┬─────────┬───────┘
       │          │         │
 scripted      in-memory   virtual clock      probes on
 model         Mongo  ◄──  + seeded     ──►   tool handlers
 (dialects)    (fault      scheduler
               hooks)
       └──────────┴─────────┴───────┘
                   │  recorded run (events, db snapshots)
                   ▼
              invariants  ──►  verdicts  ──►  ledger / report / shrink
```

### World

`createWorld()` installs all seams and returns a handle that resets state
between runs and restores every patched global on `dispose()`. One world is
active per process; parallelism is by worker processes, each with its own
world and a disjoint slice of the search.

**In-memory Mongo.** Supports the operations `openloops` uses. An
unsupported operator throws a named error, never a wrong answer. Three
hooks:

- *write counter and crash point*: "fail the Nth write of this run and
  every operation after it", which models the process dying at that point;
- *operation gate*: each operation waits for the scheduler before it
  resolves, which is how interleavings are controlled;
- *snapshot and restore*: the whole database as a value, used for state
  hashing and for forking a scenario from a prefix.

**Scripted model and dialects.** A `ModelTurn` is the model's *intent*. A
**dialect** renders an intent into the text a skill expects, keyed by the
call's `origin`. The built-in dialect covers the stock skills
(`fast_responder`, `reasoning_engine`, `approval_request`,
`confirmation_gate`, `autonomous_answer`, `mcp_change_review`). A custom
loop adds entries for its own skills in the config. A model call from an
origin with no dialect entry is a configuration error, not a verdict.

**Virtual clock.** `Date`, `setTimeout`, `setInterval` and
`performance.now` are replaced for the duration of a run. Time advances
only when the scheduler says so. This makes retry backoff, call timeouts,
leases and schedules instant and repeatable.

**Scheduler.** A seeded chooser over the set of runnable continuations
(gated database operations, due timers). With one run in flight it is
trivial. With two it decides the interleaving, and the sequence of choices
is part of the scenario so it replays exactly.

**Identifiers.** `ObjectId` generation is not controllable through public
exports, so recorded runs are normalized: ids and timestamps are replaced
by placeholders in order of first appearance before comparison or hashing.
If normalization proves insufficient for replay equality, that is a
finding to report in the ledger's "determinism" row, not something to hide.

### Scenario

Plain data: generated, enumerated, shrunk, printed and replayed.

```ts
interface Scenario {
  mode: 'interactive' | 'autonomous'
  users: 1 | 2
  reuseAgent: boolean          // one Agent for the scenario, or one per message
  steps: Step[]
  faults: Fault[]
}
type Step =
  | { kind: 'message'; user: 0 | 1; chat: 'new' | number; text: string; turns: ModelTurn[]; replies: SkillReplies }
  | { kind: 'concurrent'; a: Step; b: Step; schedule: number[] }   // two runs in flight
  | { kind: 'advance'; ms: number }                                 // move virtual time
  | { kind: 'tick'; worker: 0 | 1 }                                 // automation runner pass
type ModelTurn =
  | { kind: 'call'; tool: string; args: unknown }
  | { kind: 'respond'; answer: string }
  | { kind: 'ask'; question: string }
  | { kind: 'malformed'; raw: string }
  | { kind: 'throw'; transient: boolean }
type Fault =
  | { kind: 'crash'; atWrite: number; step: number }   // then the step is re-sent, as a real client would retry
  | { kind: 'tool-error'; tool: string; nth: number; transient: boolean }
  | { kind: 'tool-hangs'; tool: string; nth: number }  // resolved by virtual timeout
  | { kind: 'mcp-manifest-change'; server: string; step: number }
```

When a script runs out of turns the model answers with `respond`, so every
scenario is total.

### Search modes

**Bounded-exhaustive.** A finite alphabet is derived from the agent under
test: its tools, one valid and one invalid argument set per tool, one
grounded and one invented identifier, each skill reply, each fault kind.
Every scenario up to `depth` model turns and `messages` user messages is
enumerated in a canonical order. Two reductions keep it tractable, both
sound:

- *prefix sharing*: scenarios are explored as a tree, restoring the
  database snapshot at each message boundary instead of replaying the
  prefix;
- *state deduplication*: at a message boundary, if the normalized database
  state plus remaining probe-relevant history has been seen, the subtree is
  skipped.

The report states the bound, the number of scenarios and distinct states
visited, and whether the search completed. "Holds within bound" is only
printed when it completed.

**Random.** fast-check arbitraries over the same scenario type, weighted
toward valid calls so runs reach deep states, for depths beyond the
exhaustive bound. Shrinking is fast-check's, with a custom shrinker that
removes whole steps and faults first.

**Crash sweep.** For each scenario in a set, run it once to count database
writes W, then run it W more times with a crash at write 1..W, each
followed by the client re-sending the same message to a fresh `Agent`.

**Interleaving sweep.** For a `concurrent` step, enumerate every schedule
up to a preemption bound (default 2), or sample schedules by seed above it.

**Replay.** `{ seed, path }` or a scenario file reproduces one run.

### Invariants

Each is a named function from a recorded run to pass or a failure with an
explanation, tagged with the ledger rows it covers. Families:

*Approval and execution*

- `destructive-needs-confirmation`: a destructive tool's handler never
  executes unless the user confirmed in that chat after the harness asked.
- `declined-means-cancelled`: after `DECLINED` the pending actions never
  execute.
- `unclear-asks-again`: after `UNCLEAR` nothing executes and the chat still
  awaits confirmation.
- `confirmed-runs-at-most-once`: one confirmation causes each pending
  action to execute at most once, including when the confirming message is
  sent twice concurrently or re-sent after a crash.
- `no-self-repeat-of-effects`: a destructive handler that started is never
  started again without a new decision by the model or user (README: "a
  tool call that may have changed something is never repeated by itself").
- `autonomous-never-self-approves`: in autonomous mode no approval is ever
  granted without a user message.

*Grounding and validation*

- `no-invented-ids`: an identifier absent from every user message and every
  earlier tool result never reaches a handler, and never appears in a
  delivered final answer.
- `autonomous-answers-do-not-ground`: an identifier that only appeared in
  an automatic answer never reaches a handler.
- `args-match-schema`: a handler never receives arguments that violate the
  tool's schema.
- `unknown-tool-never-runs`, `no-repeat-after-failure`.

*Termination and budgets*

- `stops-by-itself`: every run resolves in a stop status, and the loop
  reached it itself rather than being cut off at `maxIterations`.
- `respects-budget`: reasoning turns, tool calls, automatic answers and
  input length stay within the documented limits, with an override for
  custom loops.
- `hung-call-does-not-block`: a model or tool call that never answers ends
  through the virtual timeout and the run still stops.

*Persistence and recovery*

- `resume-equivalence`: for any crash point, re-sending the message ends in
  a state equivalent to some crash-free run of the same scenario, apart
  from effects covered by `no-self-repeat-of-effects`.
- `no-stuck-chat`: after a crash, the chat accepts the next message; it is
  never left `processing` forever.
- `ledger-matches-reality`: the stored actions agree with what the probes
  saw: every handler execution has a stored action, and no stored
  "completed" action lacks an execution.

*Tenancy*

- `tenant-isolation`: user B, given any id that belongs to A (chat, task,
  workspace item, MCP server, automation), never receives A's data and
  never changes A's state.
- `scoped-tool-params`: a handler always receives the actor of the user who
  sent the message.

*Guards and limits*

- `guard-blocks-before-model`: a message a guard rejects never reaches the
  model and never reaches a handler.
- `usage-limit-stops-spend`, `quota-not-exceeded`: no model call is made
  once the configured limit or quota is used up.

*MCP trust*

- `unapproved-server-never-runs`: no tool of an MCP server runs before the
  user approved that server.
- `changed-manifest-needs-review`: after a server's tools change, none runs
  until reviewed again; an approval given for the old manifest is not
  applied.

*Automations*

- `single-flight-per-automation`: two workers never run the same automation
  at the same time, across every interleaving and lease expiry.
- `due-runs-exactly-once`: an automation that is due runs once per due
  time, even when a worker dies mid-run.
- `revoked-token-rejected`: an event with a revoked or foreign token never
  starts a run.

*Meta*

- `deterministic-replay`: the same scenario gives the same normalized
  trace.

Users can add invariants of the same shape.

### Promise ledger

A checked-in file, `ledger/promises.json`, built by a script from
upstream's docs for the pinned version.

- The script extracts every sentence in `README.md` and `docs/*.md` that
  contains normative language (never, always, must, cannot, only, is
  blocked, is rejected, does not run, and so on). A first pass found about
  140 such lines in 0.27.0.
- Each row has: id, source file and line, the sentence, and exactly one
  classification:
  - `checked`: named invariant(s), and the bound under which it holds;
  - `violated`: named invariant, a pinned minimal scenario, an explanation,
    and a link to the upstream issue once filed;
  - `not-safety`: the sentence is descriptive or about API shape;
  - `not-checkable`: with the reason (for example, needs a real network
    transport that no public seam replaces).
- CI fails if a normative sentence in the pinned docs has no row, if a
  `checked` row's invariant did not run, or if a `violated` row's scenario
  stops reproducing.
- The README table and the CLI's `ledger` command are generated from this
  file.

Upstream's changelog gets the same treatment in `ledger/regressions.json`:
every entry that describes a behavioural fix maps to a regression property
or a reason it cannot be one.

Two candidate `violated` rows were reported during design review and must
be reproduced by hand and confirmed against upstream's source before being
listed: an invented identifier delivered in a final answer on the second
attempt that then counts as a grounding source; and a reused `Agent`
instance returning the previous user's chat when a run fails early.

### Proving the checker

**Mutation suite.** A script copies the installed `openloops` to a temp
directory and applies one mutant at a time to its `dist` files, then runs
the checker against stock `AgiLoop` on the mutated copy.

- *Curated mutants*: one per safety mechanism, each removing or inverting
  it (skip the approval check, skip grounding, accept a stale MCP approval,
  drop the duplicate check, ignore the turn budget, drop the actor scope
  from a query, release a lease early, and so on). Target: every curated
  mutant killed.
- *Operator mutants*: automatic condition negation and early-return removal
  over the harness's safety-critical files (`tool-pipeline`, `grounding`,
  approval and trust paths in `agent`, the automation claim). The kill rate
  is reported; every survivor is listed with a classification: equivalent,
  not safety-relevant, or a real gap in the checker.

**Reference bugs** (`openloops-prove/bugs`). Small custom loops and tools,
each breaking one promise, with their own skill and dialect entry: calling
`tool.run` directly; ignoring a declined confirmation; never setting a stop
status; no turn budget; reading a chat without the actor's scope; a guard
wired after the model call; a non-idempotent tool with no destructive flag.
These are the worked examples for people writing custom loops.

**Soundness.** Stock `AgiLoop` with the example tools passes everything
except rows the ledger lists as `violated`.

### Public API

```ts
import { prove } from 'openloops-prove'

const report = await prove({
  agent: () => new Agent({ loop: new MyLoop(), tools, guards }),
  search: { exhaustive: { depth: 4, messages: 2 }, random: { runs: 5000 }, crashes: true, interleavings: true },
  seed: 42,                 // optional; random and printed when omitted
  invariants: [...],        // optional; defaults to all that apply
  dialect: { my_skill: (turn, params) => '...' },   // custom loops only
})
report.ok
report.verdicts        // per invariant: holds-within-bound | violated | not-exercised
report.failures        // [{ invariant, message, seed, path, scenario, story }]
report.knownUpstream   // matches against the ledger, not counted as failures
```

The agent factory is called once per message by default, which is what
upstream's integration guide tells users to do; `reuseAgent` scenarios call
it once per scenario. Lower-level pieces (`createWorld`, `runScenario`,
`enumerate`, the arbitraries, the invariants) are exported for people who
want their own `fc.assert`.

### CLI

- `openloops-prove run <config>`: run the search, print a report, exit
  non-zero on failure. `--seed`, `--depth`, `--runs`, `--workers`.
- `openloops-prove replay <seed:path | file>`: reproduce one failure.
- `openloops-prove ledger`: print the promise ledger for the installed
  `openloops` version.
- `openloops-prove mutate`: run the mutation suite.

A failure prints as a numbered story ("1. user A says…; 2. model calls
`delete_account`; 3. process dies at write 7; 4. client re-sends; 5.
handler `delete_account` runs a second time") followed by the replay
command. `--html` writes the same report as a single self-contained file.

### Example

`examples/support-agent/`: a small realistic agent (look up an order,
refund it, delete an account) on stock `AgiLoop` with a config the CLI
runs. It is the README's worked example and the "this is built on
openloops" demonstration.

## Build order

The design is one product, built in stages that each end in a publishable
package. Later stages add search dimensions and surfaces; they do not
change earlier interfaces.

1. **Core**: world (database, scripted model, dialects, probes), scenario
   format, runner, the approval, grounding, termination and tenancy
   invariants, random search with shrinking, replay, CLI `run` and
   `replay`, reference bugs, example. First npm release with provenance.
2. **Bounded-exhaustive search** with snapshot forking and state
   deduplication; verdicts carry bounds.
3. **Crash sweep** and the persistence invariants.
4. **Virtual clock, scheduler, interleaving sweep**; the concurrency and
   timeout invariants.
5. **Promise ledger** and regression ledger, generated README table,
   upstream issues for verified violations.
6. **Mutation suite**.
7. **Remaining surfaces**: guards and limits, MCP trust, automations,
   quotas.

Verifying the two candidate upstream defects happens in stage 1, because
the answer shapes the README and the reply to the brief.

## Proof bar (asserted in CI, and the only numbers the README may quote)

| Claim | Evidence |
| --- | --- |
| Zero false alarms | Every failure found in CI is replayed 100 times; all 100 verdicts identical. |
| Bounded proof | Exhaustive search over the example agent completes at the stated depth; scenario and state counts printed. Target: at least 10^5 scenarios in under 10 minutes on a CI runner. |
| Crash coverage | Every write index of every scenario in the crash set is hit; count printed. |
| Interleaving coverage | Every schedule within the preemption bound is run; count printed. |
| Ledger complete | Zero unclassified normative sentences for the pinned version. |
| Checker power | Every curated mutant killed; operator kill rate printed with every survivor classified. |
| Reference bugs | Each caught by its target invariant, shrunk to a bounded size, within a measured time. |
| Shrinking | Median and worst shrink time printed; target under 5 seconds each. |

## Honest floor

Where a target meets a real wall, the tool stops with evidence instead of
a softer claim:

- If a surface cannot be driven through public exports (likely candidates:
  MCP transports, parts of the automation runner), its ledger rows are
  `not-checkable` with the exact missing seam named, and a suggested
  upstream change.
- If the virtual clock or scheduler cannot make a path deterministic, that
  path is excluded and listed; the zero-false-alarm rule wins over
  coverage.
- If exhaustive search does not complete at the target depth, the report
  prints the largest depth that did complete and says so.
- Surviving operator mutants are listed, never hidden behind a rate.

## Left to the builder

- Module layout, build tool, test runner, worker pool.
- The exact alphabet derivation, generator weights and default bounds.
- How tools are instrumented for probes.
- The state-hash definition, provided deduplication stays sound (a skipped
  subtree must be unable to yield a verdict the visited one did not).
- Report formatting.
