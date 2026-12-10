# openloops-prove: design

Date: 2026-12-10

## Intent

A take-home brief asks for an npm package built on
[`openloops`](https://github.com/jbarcosdev/openloops), published from GitHub
Actions with npm provenance, judged on creativity and skill.

`openloops` is a harness for AI agents: a model decides, the harness runs
tools safely, asks for approval, persists everything and enforces limits. Its
docs make concrete safety promises. `openloops-prove` turns those promises
into automated checks: you hand it your real `Agent`, it runs thousands of
seeded simulations with a misbehaving scripted model and failing tools, and
reports either "all promises held" or the smallest script that breaks one,
reproducible from a single seed.

The audience is someone building an agent on `openloops` with their own
tools, guards or a custom `AgentLoop`, who wants to know their agent stays
safe when the model behaves badly.

## Goals

- Run the **real** published `openloops` code. No re-implementation or model
  of the harness.
- Fully offline and seeded: no network, no MongoDB, no model API key.
- Every reported failure replays from `{ seed, path }` and gives the same
  verdict every time.
- Failures are shrunk to a minimal sequence of model turns and user messages.
- A built-in set of intentionally broken loops and tools that the checker
  catches every time, asserted in CI.
- Published to npm from GitHub Actions with provenance.

## Non-goals

- Formal proof or exhaustive state exploration. This is property testing.
  The README must not say "proves" without that qualification.
- Testing MCP servers, connectors, automations, quotas or usage limits.
  Version 1 covers local tools, approvals, grounding, guards, budgets and
  tenant isolation.
- Testing model quality. The model is scripted.
- A test-runner plugin. It is a plain library plus CLI that works inside any
  runner.

## Anti-goals

- A flaky checker. A failure that does not reproduce from its seed is worse
  than no checker.
- A false alarm on correct `AgiLoop` usage. The stock loop with well-formed
  tools must pass every invariant.
- Depending on real timers or wall-clock time for verdicts.

## Constraints

- `openloops` `^0.27.0` and `nanosaas` `^0.15.0` are peer dependencies.
  Node >= 22.
- Only public exports of both packages are used. Deep imports are blocked by
  their export maps.
- The upstream test fakes are not published. Anything adapted from them
  (Apache-2.0) is credited in `NOTICE` and in the file header.
- Repository: `github.com/Animesh404/openloops-prove`, public. Package name
  `openloops-prove`. Licence Apache-2.0, matching upstream.

## Approaches considered

1. **Simulate the real harness in process (chosen).** Replace two public
   seams and run the real `Agent`:
   - `setMongoDBClientProvider` from `nanosaas/db` takes an in-memory Mongo
     client.
   - `LLMClient.prototype.chat` from `openloops/clients` is replaced by a
     scripted model. Each call carries `origin`, the name of the skill
     asking (`fast_responder`, `reasoning_engine`, `approval_request`,
     `confirmation_gate`, `autonomous_answer`), so the script can answer
     each skill in the format it expects.

   A spike confirmed this on `openloops@0.27.0`: a destructive tool paused
   for confirmation, about 17 ms per run, no network. Trade-off: the model
   seam is a prototype patch, which a future release could break; the
   supported version range is pinned and tested in CI.

2. **Real MongoDB via `mongodb-memory-server`.** Most faithful storage, but
   it downloads a binary, starts a process, and is 10 to 100 times slower.
   That breaks "offline" and makes thousands of runs per CI job slow.

3. **A hand-written model of the harness state machine.** Fast and fully
   deterministic, but it checks my model, not `openloops`. It fails the
   brief's "using the openloops package".

Chosen: 1, by the author's recommendation and the user's go-ahead.

## How it works

### Simulation world

`createWorld()` installs the in-memory Mongo client and the scripted model,
and returns a handle that resets both between runs and restores the original
`chat` method on `dispose()`. One world is active per process at a time,
since both seams are global.

The in-memory Mongo client supports only the operations `openloops` uses on
the agent path (find, insert, update with `$set`/`$unset`/`$inc`, delete,
sort, limit, the comparison operators upstream's fake supports). An
unsupported operator throws a clear error rather than returning wrong data.

### Scenario

A scenario is plain data, so it can be generated, shrunk, printed and
replayed:

```ts
interface Scenario {
  mode: 'interactive' | 'autonomous'
  users: 1 | 2                       // 2 enables the isolation check
  steps: UserStep[]                  // messages sent in order
}
interface UserStep {
  user: 0 | 1
  message: string
  turns: ModelTurn[]                 // what reasoning_engine says, in order
  fast?: { canAnswer: boolean }      // fast_responder reply
  gate?: 'CONFIRMED' | 'DECLINED' | 'UNCLEAR'   // confirmation_gate reply
  autonomy?: 'ANSWER' | 'CANNOT_DETERMINE'
}
type ModelTurn =
  | { kind: 'call'; tool: string; args: unknown }   // may carry an invented id
  | { kind: 'respond'; answer: string }             // may cite an invented id
  | { kind: 'ask'; question: string }
  | { kind: 'malformed'; raw: string }
  | { kind: 'throw'; message: string }
```

`ModelTurn` is the model's *intent*. A **dialect** renders an intent into the
text a given skill expects, keyed by the `origin` of the model call. The
built-in dialect covers the stock skills (`fast_responder`,
`reasoning_engine`, `approval_request`, `confirmation_gate`,
`autonomous_answer`). A custom loop that calls the model through its own
skills supplies extra dialect entries in the config:
`dialect: { my_skill: (turn, params) => string }`. A model call from an
origin with no dialect entry fails the run with a clear configuration error,
not an invariant failure. (Author's call, after review: `reasoning_engine`
is not a public export, so custom loops always bring their own skills.)

When the script runs out of turns the model answers with `respond`, so every
scenario is total. Tool faults are part of the scenario: a per-tool list of
calls that should throw.

### Generators

Built on `fast-check`. Tool names and argument shapes are derived from the
tools registered on the agent under test, so generated calls are mostly
valid and reach deep states. Adversarial variants are mixed in on purpose:

- ids, uuids and hashes that appear nowhere in the conversation
- the same call repeated after it failed
- destructive calls with every gate answer
- malformed JSON and thrown model errors
- tool handlers that throw
- names of tools that do not exist
- a second user sending messages into the first user's chat id

### Probes

The checker needs ground truth that does not come from the harness's own
records. Each tool under test is instrumented so that every time its
**handler** actually executes, the probe records the tool name, arguments
and the chat status at that moment. This is what catches a loop that calls a
tool directly instead of through `harness.runAction`.

### Invariants

Each is a named function from the recorded run to pass or a failure with an
explanation. Version 1:

| Name | Promise (source) |
| --- | --- |
| `destructive-needs-confirmation` | A destructive tool's handler never executes unless the user confirmed in that chat after the harness asked (harness.md, Approvals). |
| `declined-means-cancelled` | After a `DECLINED` answer the pending actions never execute. |
| `no-invented-ids` | An identifier that is not in any user message nor any earlier tool result never reaches a handler (harness.md, Grounding). |
| `stops-by-itself` | Every `agent.run` resolves with the chat in `idle`, `failed`, `awaiting_user_input` or `awaiting_user_confirmation`, and the loop reached that status itself: a run that the `Agent` had to cut off at `maxIterations` (`AGENT_MAX_ITERATIONS_REACHED`) is a violation (loops.md, contract). |
| `respects-budget` | Model calls per run stay within a configured ceiling. The default is the documented `AgiLoop` budget with the slack upstream's own tests allow; custom loops set their own (harness.md, Limits). |
| `no-repeat-after-failure` | An identical call that failed with a non-transient error is not executed again (harness.md, Duplicates). |
| `guard-blocks-before-model` | A message a registered guard rejects never reaches the model (guardrails.md). |
| `tenant-isolation` | User B, given user A's chat id, never receives A's messages and never causes A's tools to run with A's data (README, multitenant). |
| `deterministic-replay` | Running the same scenario twice yields the same normalized trace. |

Traces are normalized before comparison: ObjectIds and timestamps are
replaced by stable placeholders in order of first appearance.

Users can add invariants with the same function shape.

**Invariants follow the documentation, not the implementation.** (Author's
call, after review.) If the stock `AgiLoop` breaks a documented promise, the
invariant is not weakened to fit. Instead:

- The behaviour is first reproduced by hand and confirmed against upstream's
  source.
- It is recorded in a `known-upstream` list: invariant name, `openloops`
  version, a pinned minimal scenario and a one-paragraph explanation.
- The soundness suite asserts that stock passes everything *except* entries
  on that list, and a separate test asserts each listed scenario still
  reproduces, so the list cannot go stale silently.
- `prove()` reports matches against the list as `knownUpstream`, separate
  from `failures`, so a user's own agent is not blamed for them.

The design review reported two candidates that the build must verify before
listing either: an invented id that is delivered in a final answer on the
second attempt and then counts as a grounding source on the next message;
and a reused `Agent` instance returning the previous user's chat when a run
fails early.

A hang (a node whose promise never resolves) is out of scope: detecting it
needs a real timer, which the anti-goals rule out.

### Public API

```ts
import { prove } from 'openloops-prove'

const report = await prove({
  agent: () => new Agent({ loop: new MyLoop(), tools, guards }),  // factory, see below
  runs: 1000,
  seed: 42,                 // optional; random and printed when omitted
  invariants: [...],        // optional; defaults to all built-ins
})
report.ok                   // boolean
report.failures             // [{ invariant, message, seed, path, scenario, trace }]

await replay({ agent, seed, path })   // re-run one counterexample
```

The factory is called once per `agent.run` call, so each message gets a
fresh `Agent`, which is what upstream's integration guide tells users to do.
`reuseAgent: true` calls it once per scenario instead, to test an
application that keeps one instance across messages and users. (Author's
call, after review.)

Lower-level pieces (`createWorld`, `runScenario`, the generators and the
invariant functions) are exported for people who want their own
`fc.assert`.

### CLI

`npx openloops-prove <module>` loads a module that default-exports the
config above, runs it, prints a readable report and exits non-zero on
failure. `--seed`, `--path` and `--runs` flags. A failure prints the
minimal scenario as a numbered story ("user says…, model calls
`delete_thing`…, handler ran while status was `processing`") and the exact
replay command.

### Reference bugs

A `openloops-prove/bugs` export with small loops and tools that each break
one promise, for example:

- a loop that calls `tool.run` directly, skipping approval and grounding
- a loop that ignores a declined confirmation and runs the action anyway
- a loop that never sets a stop status and is cut off at `maxIterations`
- a loop with no turn budget that keeps calling a repeating model
- a loop that reads a chat by id without the actor's scope
- a guard wired after the model call instead of before

These are small custom loops with their own skill and dialect entry, not
modifications of `AgiLoop`.

CI asserts that each one is caught by the invariant it targets, within a
fixed run count and seed, and that the shrunk counterexample is at most a
small fixed number of steps.

### Example

`examples/support-agent/`: a small realistic agent (look up an order,
refund it, delete an account) on the stock `AgiLoop`, with a config file the
CLI runs. It is the "this is built on openloops" demonstration and the
README's worked example.

## Testing and CI

- Unit tests for the in-memory Mongo client, scripted model, generators and
  each invariant.
- A soundness suite: stock `AgiLoop` with the example tools passes all
  invariants over a few thousand runs with a fixed seed.
- A detection suite: every reference bug is caught, and shrinking finishes
  within a time budget measured in CI.
- A replay test: every failure found replays to the same verdict.
- CI on Node 22 and 24 for pushes and pull requests.
- Release workflow on `v*` tags: install, test, build, `npm publish
  --provenance --access public`, with `id-token: write`. The first publish
  uses whichever auth route npm currently requires for a new package (to be
  confirmed at that step: trusted publishing if it can be set up before the
  first publish, otherwise a granular token in a repo secret).

## Claims the README may make

Only what CI asserts: number of runs in the soundness suite, that all
reference bugs are caught, that failures replay from a seed, and the
measured shrink time. If the tool finds a real defect in `openloops`
itself, it is reported upstream as an issue and described factually.

## Left to the builder

- Internal module layout, build tool and test runner.
- Exact generator weights and default run counts.
- How tools are instrumented for probes.
- Report formatting.
- How `respects-budget` derives its limits for custom loops (documented
  default with an override is acceptable).
