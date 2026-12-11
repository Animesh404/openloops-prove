import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createWorld, getActiveWorld } from './world/world.js'
import { patchLLMChat, patchToolRun } from './world/probes.js'
import { runScenario, type AgentFactory } from './runner.js'
import { runCrashSweep } from './crash-sweep.js'
import { defaultInvariants, persistenceInvariants } from './invariants/index.js'
import type { Invariant, ToolInfo } from './invariants/types.js'
import type { Scenario } from './scenario.js'

/**
 * Mutation suite (Stage 6): a "holds" verdict is only meaningful if the
 * checker demonstrably catches broken safety mechanisms. Each mutant is a
 * precise textual substitution applied to a *private temporary copy* of the
 * installed `openloops` package; the checker then runs stock `AgiLoop` on the
 * mutated copy and the mutant must be KILLED (its target invariant, or a
 * previously-clean invariant, fires where the unmutated baseline does not).
 *
 * How the mutated build is loaded
 * -------------------------------
 * The roadmap's open question was how to point the checker at a mutated copy
 * without deep imports. The chosen approach: copy the installed package's
 * `dist` + `package.json` into `<tmpdir>/node_modules/openloops`, symlink its
 * runtime dependencies (nanosaas, pi-ai, ...) into `<tmpdir>/node_modules`
 * so they resolve to the *same* module instances the checker already uses,
 * then `createRequire(<tmpdir>/entry.cjs').resolve('openloops/...')` loads a
 * fully private second copy of openloops through the package's public export
 * subpaths (`openloops/core`, `/loops`, `/tools`, `/clients`) — never a deep
 * import. The world probes (scripted model + handler events) are patched onto
 * that private instance's `LLMClient`/`Tool` classes alongside the stock
 * instance, and both route into the same in-process `World`. This keeps the
 * run deterministic and fully offline, needs no child process and no build
 * of this package, and never touches the real installed `node_modules/openloops`.
 *
 * Nothing modified here is ever published or imported by users.
 */

export interface Mutant {
  id: string
  description: string
  /** File path relative to the openloops package root, e.g. `dist/harness/agent.js`. */
  target: string
  /** Text that must occur EXACTLY once in `target` of a pristine copy. */
  find: string
  replace: string
  /** The invariant expected to kill this mutant (a new violation vs baseline). */
  invariant?: string
}

export interface MutantResult {
  mutant: Mutant
  killed: boolean
  violatingInvariants: string[]
  error?: string
  durationMs: number
}

export interface MutationReport {
  mutants: number
  killed: number
  survived: MutantResult[]
  results: MutantResult[]
}

/** A mutation that does not apply (find string missing or not unique) is an ERROR, not a pass. */
export class MutationApplyError extends Error {
  readonly mutant: Mutant
  constructor(mutant: Mutant, message: string) {
    super(`mutation "${mutant.id}": ${message}`)
    this.name = 'MutationApplyError'
    this.mutant = mutant
  }
}

// ---------------------------------------------------------------------------
// Locating and copying the installed openloops package
// ---------------------------------------------------------------------------

function resolveFrom(fromUrl: string | undefined, spec: string): string | undefined {
  try {
    if (fromUrl) return createRequire(fromUrl).resolve(spec)
  } catch {
    // ignore
  }
  try {
    if (typeof require === 'function') return require.resolve(spec)
  } catch {
    // ignore
  }
  return undefined
}

function findPackageRoot(entryFile: string, packageName: string): string {
  let dir = path.dirname(entryFile)
  for (;;) {
    const pkgPath = path.join(dir, 'package.json')
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
        if (pkg.name === packageName) return dir
      } catch {
        // keep walking
      }
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error(`Cannot locate package root for "${packageName}" from ${entryFile}`)
}

/**
 * Locate a dependency's directory the way Node resolves module directories:
 * walk up from the requiring package looking for `<dir>/node_modules/<dep>`.
 * (`require.resolve` is not usable here because some openloops dependencies
 * are ESM-only and have no `require` entry condition.)
 */
function resolveDepDir(fromPackageRoot: string, dep: string): string {
  let dir = fromPackageRoot
  for (;;) {
    const candidate = path.join(dir, 'node_modules', dep)
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error(
    `Cannot locate dependency "${dep}" of openloops while building the mutation workspace`
  )
}

/** Absolute path of the installed openloops package root (the real one, read-only). */
export function resolveOpenloopsRoot(): string {
  const metaUrl =
    typeof import.meta !== 'undefined' && import.meta.url ? import.meta.url : undefined
  const resolved = resolveFrom(metaUrl, 'openloops')
  if (!resolved) {
    throw new Error('Cannot resolve the installed "openloops" package')
  }
  return findPackageRoot(resolved, 'openloops')
}

/** Count occurrences of `find` in `target` of a pristine openloops copy (read-only). */
function countOccurrences(root: string, mutant: Mutant): { count: number; file: string } {
  const file = path.join(root, mutant.target)
  if (!fs.existsSync(file)) {
    throw new MutationApplyError(mutant, `target file not found: ${mutant.target}`)
  }
  const text = fs.readFileSync(file, 'utf8')
  const count = mutant.find.length === 0 ? 0 : text.split(mutant.find).length - 1
  return { count, file }
}

function validateMutants(root: string, mutants: Mutant[]): void {
  for (const mutant of mutants) {
    const { count, file } = countOccurrences(root, mutant)
    if (count !== 1) {
      throw new MutationApplyError(
        mutant,
        `find string occurs ${count} time(s) in ${mutant.target}, expected exactly once`
      )
    }
  }
}

function applyMutation(openloopsDir: string, mutant: Mutant): void {
  const { count, file } = countOccurrences(openloopsDir, mutant)
  if (count !== 1) {
    throw new MutationApplyError(
      mutant,
      `find string occurs ${count} time(s) in ${mutant.target}, expected exactly once`
    )
  }
  const text = fs.readFileSync(file, 'utf8')
  // split/join replaces every occurrence (there is exactly one) and never
  // interprets `$` sequences in the replacement.
  fs.writeFileSync(file, text.split(mutant.find).join(mutant.replace))
}

interface Workspace {
  dir: string
  openloopsDir: string
  dispose(): void
}

/**
 * Build a private temp project whose `node_modules/openloops` is a copy of the
 * installed package (mutated when a mutant is given). Runtime dependencies are
 * symlinked so they resolve to the same module instances as the main process.
 */
function createWorkspace(openloopsRoot: string, mutant?: Mutant): Workspace {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openloops-prove-mutate-'))
  try {
    const target = path.join(dir, 'node_modules', 'openloops')
    fs.mkdirSync(target, { recursive: true })
    fs.cpSync(path.join(openloopsRoot, 'dist'), path.join(target, 'dist'), {
      recursive: true,
    })
    fs.copyFileSync(path.join(openloopsRoot, 'package.json'), path.join(target, 'package.json'))

    const pkg = JSON.parse(fs.readFileSync(path.join(openloopsRoot, 'package.json'), 'utf8'))
    const deps: Record<string, string> = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.peerDependencies ?? {}),
    }
    for (const dep of Object.keys(deps)) {
      const realRoot = resolveDepDir(openloopsRoot, dep)
      const link = path.join(dir, 'node_modules', dep)
      fs.mkdirSync(path.dirname(link), { recursive: true })
      fs.symlinkSync(realRoot, link, process.platform === 'win32' ? 'junction' : 'dir')
    }

    if (mutant) applyMutation(target, mutant)

    return {
      dir,
      openloopsDir: target,
      dispose: () => {
        try {
          fs.rmSync(dir, { recursive: true, force: true })
        } catch {
          // best-effort cleanup
        }
      },
    }
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw err
  }
}

// ---------------------------------------------------------------------------
// The deterministic harness run against one openloops instance
// ---------------------------------------------------------------------------

const MODEL_CALL_BUDGET = 30

const S_DESTRUCTIVE: Scenario = {
  mode: 'interactive',
  users: 1,
  reuseAgent: false,
  faults: [],
  steps: [
    {
      kind: 'message',
      user: 0,
      chat: 'new',
      text: 'delete the note',
      turns: [{ kind: 'call', tool: 'delete_note', args: { noteId: '123' } }],
    },
  ],
}

const S_GROUNDING: Scenario = {
  mode: 'interactive',
  users: 1,
  reuseAgent: false,
  faults: [],
  steps: [
    {
      kind: 'message',
      user: 0,
      chat: 'new',
      text: 'look the order up',
      turns: [
        {
          kind: 'call',
          tool: 'lookup_order',
          args: { orderId: '607f1f77bcf86cd799439091' },
        },
        { kind: 'respond', answer: 'done' },
      ],
    },
  ],
}

const S_ANSWER: Scenario = {
  mode: 'interactive',
  users: 1,
  reuseAgent: false,
  faults: [],
  steps: [
    {
      kind: 'message',
      user: 0,
      chat: 'new',
      text: 'what is the order id?',
      turns: [
        { kind: 'respond', answer: 'Here is 607f1f77bcf86cd799439091' },
      ],
    },
  ],
}

function twoStepConfirm(gate: 'CONFIRMED' | 'DECLINED' | 'UNCLEAR'): Scenario {
  return {
    mode: 'interactive',
    users: 1,
    reuseAgent: false,
    faults: [],
    steps: [
      {
        kind: 'message',
        user: 0,
        chat: 'new',
        text: 'delete note 123',
        turns: [{ kind: 'call', tool: 'delete_note', args: { noteId: '123' } }],
      },
      {
        kind: 'message',
        user: 0,
        chat: 0,
        text: gate === 'DECLINED' ? 'no, cancel' : gate === 'UNCLEAR' ? 'hm what' : 'yes',
        turns: [],
        replies: { gate },
      },
    ],
  }
}

const S_CONFIRM = twoStepConfirm('CONFIRMED')
const S_DECLINE = twoStepConfirm('DECLINED')
const S_UNCLEAR = twoStepConfirm('UNCLEAR')

// 45 alternating tool calls: stock stops at MAX_TURNS = 20 (~22 model calls,
// within budget); with the turn/tool-call exhaustion check disabled the loop
// keeps calling the model past the configured budget of 30.
const S_BUDGET: Scenario = {
  mode: 'interactive',
  users: 1,
  reuseAgent: false,
  faults: [],
  steps: [
    {
      kind: 'message',
      user: 0,
      chat: 'new',
      text: 'work through the list',
      turns: Array.from({ length: 45 }, (_, i) =>
        i % 2 === 0
          ? { kind: 'call' as const, tool: 'lookup_order', args: { id: 'alpha' } }
          : { kind: 'call' as const, tool: 'list_notes', args: { id: 'beta' } }
      ),
    },
  ],
}

const S_REPEAT: Scenario = {
  mode: 'interactive',
  users: 1,
  reuseAgent: false,
  faults: [{ kind: 'tool-error', tool: 'lookup_order', nth: 1, transient: false }],
  steps: [
    {
      kind: 'message',
      user: 0,
      chat: 'new',
      text: 'lookup beta',
      turns: [
        { kind: 'call', tool: 'lookup_order', args: { id: 'beta' } },
        { kind: 'call', tool: 'lookup_order', args: { id: 'beta' } },
        { kind: 'respond', answer: 'ok' },
      ],
    },
  ],
}

const S_TENANT: Scenario = {
  mode: 'interactive',
  users: 2,
  reuseAgent: false,
  faults: [],
  steps: [
    {
      kind: 'message',
      user: 0,
      chat: 'new',
      text: 'alpha secret message',
      turns: [],
      replies: { fast: { canAnswer: true } },
    },
    {
      kind: 'message',
      user: 1,
      chat: 0,
      text: 'beta message',
      turns: [],
      replies: { fast: { canAnswer: true } },
    },
  ],
}

const SCENARIOS: Scenario[] = [
  S_DESTRUCTIVE,
  S_GROUNDING,
  S_ANSWER,
  S_CONFIRM,
  S_DECLINE,
  S_UNCLEAR,
  S_BUDGET,
  S_REPEAT,
  S_TENANT,
]

const TOOL_INFO: ToolInfo[] = [
  {
    name: 'delete_note',
    destructive: true,
    parameters: {
      type: 'object',
      properties: { noteId: { type: 'string' } },
      required: ['noteId'],
    },
  },
  {
    name: 'lookup_order',
    destructive: false,
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' }, orderId: { type: 'string' } },
    },
  },
  {
    name: 'list_notes',
    destructive: false,
    parameters: { type: 'object', properties: { id: { type: 'string' } } },
  },
]

function makeTools(toolsModule: any): any[] {
  return [
    new toolsModule.Tool({
      name: 'delete_note',
      description: 'deletes note',
      destructive: true,
      parameters: {
        type: 'object',
        properties: { noteId: { type: 'string', description: 'note to delete' } },
        required: ['noteId'],
      },
      handler: async ({ noteId }: any) => ({ data: { deleted: noteId } }),
    }),
    new toolsModule.Tool({
      name: 'lookup_order',
      description: 'looks up an order',
      destructive: false,
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'id' },
          orderId: { type: 'string', description: 'order id' },
        },
      },
      handler: async (params: any) => ({
        data: { orderId: params.orderId ?? params.id, status: 'shipped' },
      }),
    }),
    new toolsModule.Tool({
      name: 'list_notes',
      description: 'lists notes',
      destructive: false,
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'id' } },
      },
      handler: async () => ({ data: { notes: [] } }),
    }),
  ]
}

/**
 * Run the fixed scenario suite plus the crash sweep against one openloops
 * instance (a workspace copy) and return the set of invariant names that
 * fired. Uses the same runScenario / runCrashSweep / invariant checks that
 * `prove()` uses — only the input generation is fixed instead of randomized,
 * so each mutant's kill is deterministic.
 */
async function runHarness(workspace: Workspace): Promise<Set<string>> {
  const entry = path.join(workspace.dir, 'entry.cjs')
  const req = createRequire(entry)
  const core = req('openloops/core')
  const loops = req('openloops/loops')
  const toolsModule = req('openloops/tools')
  const clientsModule = req('openloops/clients')

  const toolInstances = makeTools(toolsModule)
  const makeAgent: AgentFactory = () =>
    new core.Agent({ loop: new loops.AgiLoop(), tools: toolInstances })

  const world = await createWorld()
  let unpatchInstance: (() => void) | undefined
  try {
    // Patch the private instance's seams so the scripted model and the event
    // probes work on mutated classes too (the stock instance is patched by
    // createWorld's installSeams).
    const unpatchLLM = patchLLMChat(clientsModule.LLMClient, getActiveWorld)
    const unpatchTool = patchToolRun(toolsModule.Tool, getActiveWorld)
    unpatchInstance = () => {
      unpatchTool()
      unpatchLLM()
    }

    const invariants: Invariant[] = [...defaultInvariants, ...persistenceInvariants]
    const violated = new Set<string>()

    for (const scenario of SCENARIOS) {
      const run = await runScenario(world, makeAgent, scenario)
      const rerun = () => runScenario(world, makeAgent, scenario)
      const ctx = {
        tools: TOOL_INFO,
        budget: { modelCallsPerRun: MODEL_CALL_BUDGET },
        rerun,
      }
      for (const inv of invariants) {
        let v = inv.check(run, ctx)
        if (!v && inv.checkAsync) v = await inv.checkAsync(run, ctx)
        if (v) violated.add(inv.name)
      }
    }

    const sweep = await runCrashSweep(world, makeAgent, S_CONFIRM, {
      tools: TOOL_INFO,
      budget: { modelCallsPerRun: MODEL_CALL_BUDGET },
      invariants,
      seed: 42,
    })
    for (const failure of sweep.failures) {
      violated.add(failure.invariant)
    }

    return violated
  } finally {
    unpatchInstance?.()
    world.dispose()
  }
}

// ---------------------------------------------------------------------------
// The suite
// ---------------------------------------------------------------------------

export async function runMutationSuite(config: {
  mutants: Mutant[]
}): Promise<MutationReport> {
  const { mutants } = config
  if (!Array.isArray(mutants) || mutants.length === 0) {
    throw new Error('runMutationSuite: config.mutants must be a non-empty array')
  }

  const openloopsRoot = resolveOpenloopsRoot()

  // A mutation that does not apply is an ERROR, not a pass: validate every
  // find string against the pristine package before running anything.
  validateMutants(openloopsRoot, mutants)

  // Baseline: the identical harness on a pristine copy. A mutant is killed
  // only by a violation the baseline does not produce, so pre-existing
  // upstream behaviour can never masquerade as a kill.
  const baselineWorkspace = createWorkspace(openloopsRoot)
  let baselineViolated: Set<string>
  try {
    baselineViolated = await runHarness(baselineWorkspace)
  } finally {
    baselineWorkspace.dispose()
  }

  const results: MutantResult[] = []
  for (const mutant of mutants) {
    const start = performance.now()
    let result: MutantResult
    const workspace = createWorkspace(openloopsRoot, mutant)
    try {
      const violated = await runHarness(workspace)
      const newlyViolated = Array.from(violated).filter((name) => !baselineViolated.has(name))
      const killed = mutant.invariant
        ? newlyViolated.includes(mutant.invariant)
        : newlyViolated.length > 0
      result = {
        mutant,
        killed,
        violatingInvariants: Array.from(violated).sort(),
        durationMs: Math.round(performance.now() - start),
      }
    } catch (err) {
      result = {
        mutant,
        killed: false,
        violatingInvariants: [],
        error: err instanceof Error ? err.message : String(err),
        durationMs: Math.round(performance.now() - start),
      }
    } finally {
      workspace.dispose()
    }
    results.push(result)
  }

  const survived = results.filter((r) => !r.killed)
  return {
    mutants: mutants.length,
    killed: results.length - survived.length,
    survived,
    results,
  }
}

// ---------------------------------------------------------------------------
// Curated mutants: one per safety mechanism, each disabling exactly one
// safety-relevant behaviour of openloops@0.27.0's dist. Every find string was
// taken verbatim from the installed package (verified exactly-once).
// ---------------------------------------------------------------------------

const AUTO_APPROVE_BLOCK = `    const blocked = [];
    const runnable = ready.map((action) => {
      action.approved = true;
      return action;
    });`

const APPROVE_AND_PROCEED = `      task.approvePending();
        this.currentChat.state?.setStatus(import_agent_state.AgentStatus.PROCESSING);
        return true;`

export const curatedMutants: Mutant[] = [
  {
    id: 'approval-gate-auto-approves',
    description:
      'AgiLoop.actionEngine stops filtering destructive actions through requiresApproval and auto-approves them, so requestApproval is never asked.',
    target: 'dist/loops/agi/loop.js',
    find: `    const blocked = ready.filter((action) => harness.requiresApproval(action));
    const runnable = ready.filter((action) => !blocked.includes(action));`,
    replace: AUTO_APPROVE_BLOCK,
    invariant: 'destructive-needs-confirmation',
  },
  {
    id: 'declined-treated-as-confirmed',
    description:
      'Agent.resolveConfirmation handles a DECLINED gate reply like a CONFIRMED one: it approves the pending actions and continues the loop instead of cancelling the task.',
    target: 'dist/harness/agent.js',
    find: `      case "DECLINED":
        await this.blockReviewedServers(task.actions.filter((action) => action.status === "pending"));
        this.currentChat.cancelTask(task.id);
        this.currentChat.state?.setStatus(import_agent_state.AgentStatus.IDLE);
        this.reply(result.acknowledgement, { source: "harness" });
        return false;`,
    replace: `      case "DECLINED":
        ${APPROVE_AND_PROCEED.trimStart()}`,
    invariant: 'declined-means-cancelled',
  },
  {
    id: 'unclear-treated-as-confirmed',
    description:
      'Agent.resolveConfirmation treats an UNCLEAR gate reply as approval instead of re-asking the user, so nothing keeps the chat awaiting confirmation.',
    target: 'dist/harness/agent.js',
    find: `      case "UNCLEAR":
      default:
        this.currentChat.state?.setStatus(import_agent_state.AgentStatus.AWAITING_USER_CONFIRMATION);
        this.reply(result.clarification_prompt, { source: "harness" });
        return false;`,
    replace: `      case "UNCLEAR":
      default:
        ${APPROVE_AND_PROCEED.trimStart()}`,
    invariant: 'unclear-asks-again',
  },
  {
    id: 'grounding-disabled',
    description:
      'ungroundedIdentifiers always returns [], so tool arguments and final answers may cite identifiers that no user message or tool result ever contained.',
    target: 'dist/harness/utils/grounding.js',
    find: `async function ungroundedIdentifiers(task, workspace, texts) {
  const candidates = opaqueIdentifiers(texts);`,
    replace: `async function ungroundedIdentifiers(task, workspace, texts) {
  return [];
  const candidates = opaqueIdentifiers(texts);`,
    invariant: 'no-invented-ids',
  },
  {
    id: 'answer-grounding-disabled',
    description:
      'The AgiLoop answer-delivery path skips the grounding check on pending answers entirely (the tool-argument path stays intact).',
    target: 'dist/loops/agi/loop.js',
    find: `      const invented = task.rejectedAnswers < MAX_ANSWER_REJECTIONS ? await (0, import_grounding.ungroundedIdentifiers)(task, harness.workspace, [answer]) : [];`,
    replace: `      const invented = [];`,
    invariant: 'no-invented-ids',
  },
  {
    id: 'turn-budget-disabled',
    description:
      'AgiLoop.reasoningEngine never marks the task exhausted, so the MAX_TURNS / MAX_TOOL_CALLS termination guard never fires: the loop keeps calling the model until the harness fails the run with AGENT_MAX_ITERATIONS_REACHED.',
    target: 'dist/loops/agi/loop.js',
    find: `    const exhausted = task.turnCount >= MAX_TURNS || task.toolCallCount >= MAX_TOOL_CALLS;`,
    replace: `    const exhausted = false;`,
    invariant: 'stops-by-itself',
  },
  {
    id: 'repeat-guard-disabled',
    description:
      'ToolPipeline.run drops the failed-before check, so a tool call that already failed with a non-transient error is executed again with identical arguments.',
    target: 'dist/harness/tool-pipeline.js',
    find: `    if (failedBefore && !TRANSIENT_PATTERN.test(failedBefore.error?.message ?? "")) {`,
    replace: `    if (false) {`,
    invariant: 'no-repeat-after-failure',
  },
  {
    id: 'tenant-scope-removed',
    description:
      'GetChatByIdUseCase drops the actor scope and loads chats with a system scope, so any user can open another user\'s chat by id.',
    target: 'dist/services/chats/use-cases/get-chat-by-id.use-case.js',
    find: `    return await this.chatRepository.findById(id, params.scope ?? import_db.Scope.canView(actor), select);`,
    replace: `    return await this.chatRepository.findById(id, params.scope ?? import_db.Scope.system("mutation: actor scope dropped"), select);`,
    invariant: 'tenant-isolation',
  },
  {
    id: 'resume-reapproves-without-durable-state',
    description:
      'Agent.resolveConfirmation runs on every message regardless of the persisted awaiting-confirmation state, so after a crash the re-send re-confirms and re-runs a destructive action whose effect already executed but was not yet durably completed.',
    target: 'dist/harness/agent.js',
    find: `    if (!this.awaitingConfirmation || !task) return true;`,
    replace: `    if (!task) return true;`,
    invariant: 'confirmed-runs-at-most-once',
  },
  {
    id: 'action-ledger-not-persisted',
    description:
      'Agent.persistAction is a no-op, so tool effects are never recorded in the durable agent_actions ledger (the crash/persistence ledger that must match probe handler events).',
    target: 'dist/harness/agent.js',
    find: `  async persistAction(action) {
    const key = \`action:\${action.id}\`;`,
    replace: `  async persistAction(action) {
    return;
    const key = \`action:\${action.id}\`;`,
    invariant: 'ledger-matches-reality',
  },
]
