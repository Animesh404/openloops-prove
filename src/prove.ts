import fc from 'fast-check'
import { createWorld } from './world/world.js'
import type { Dialect } from './world/dialects.js'
import { ConfigurationError } from './errors.js'
import type { RecordedRun } from './events.js'
import { normalize } from './events.js'
import type { Scenario } from './scenario.js'
import { runScenario, type AgentFactory } from './runner.js'
import type {
  CheckContext,
  Invariant,
  ToolInfo,
  Verdict,
  Violation,
} from './invariants/types.js'
import { defaultInvariants, persistenceInvariants } from './invariants/index.js'
import { deriveAlphabet } from './generate/alphabet.js'
import { scenarioArbitrary } from './generate/arbitraries.js'
import { knownUpstream } from './known-upstream.js'
import { renderStory } from './report/story.js'
import { runCrashSweep } from './crash-sweep.js'

export interface ProveConfig {
  agent: AgentFactory
  runs?: number
  seed?: number
  invariants?: Invariant[]
  dialect?: Record<string, Dialect>
  budget?: { modelCallsPerRun?: number }
  maxSteps?: number
  maxTurns?: number
  reuseAgent?: boolean | 'both'
  search?: {
    crashes?: boolean
    crashScenarios?: number
  }
}

export interface Failure {
  invariant: string
  message: string
  seed: number
  path: string
  scenario: Scenario
  run: RecordedRun
  violation: Violation
  story: string
  configPath?: string
  shrinkMs?: number
}

export interface Report {
  ok: boolean
  seed: number
  runs: number
  verdicts: Record<string, Verdict>
  failures: Failure[]
  knownUpstream: Failure[]
  durationMs: number
  crashCoverage?: {
    scenarios: number
    crashPointsHit: number
  }
}

export async function prove(config: ProveConfig): Promise<Report> {
  const startTime = performance.now()
  const seed =
    config.seed !== undefined
      ? config.seed
      : Math.floor(Math.random() * 0x7fffffff)
  const totalRuns = config.runs !== undefined ? config.runs : 1000
  const baseInvariants = config.invariants ?? defaultInvariants
  const allInvariants = config.search?.crashes
    ? Array.from(new Set([...baseInvariants, ...persistenceInvariants]))
    : baseInvariants
  const budget = { modelCallsPerRun: config.budget?.modelCallsPerRun ?? 30 }

  const sampleAgent = await config.agent()
  const tools: ToolInfo[] = ((sampleAgent as any).tools ?? []).map(
    (t: any) => ({
      name: t.name,
      destructive: Boolean(t.destructive),
      parameters: t.parameters,
    })
  )

  const alphabet = deriveAlphabet(tools)
  const scenarioArb = scenarioArbitrary(alphabet, {
    maxSteps: config.maxSteps ?? 4,
    maxTurns: config.maxTurns ?? 4,
    reuseAgent: config.reuseAgent ?? false,
  })

  const world = await createWorld({ dialects: config.dialect })

  try {
    let runsCompleted = 0
    let passIndex = 0
    let activeInvariants = [...allInvariants]
    const exercisedSet = new Set<string>()
    const failures: Failure[] = []
    const knownUpstreamFailures: Failure[] = []

    while (runsCompleted < totalRuns && activeInvariants.length > 0) {
      const passSeed = (seed + passIndex) | 0
      const runsRemaining = totalRuns - runsCompleted
      let targetInvariant: Invariant | null = null
      let shrinkStartTime: number | null = null
      let capturedConfigError: unknown = null
      let runIndex = 0

      const prop = fc.asyncProperty(scenarioArb, async (scenario) => {
        runIndex++
        const shouldRerun =
          runIndex === 1 || runIndex % 25 === 0 || targetInvariant !== null

        const rerun = async () => runScenario(world, config.agent, scenario)
        const ctx: CheckContext = {
          tools,
          budget,
          rerun: shouldRerun ? rerun : undefined,
        }

        let run: RecordedRun
        try {
          run = await runScenario(world, config.agent, scenario)
        } catch (err) {
          if (err instanceof ConfigurationError) {
            capturedConfigError = err
            throw err
          }
          if (world.model.lastError instanceof ConfigurationError) {
            capturedConfigError = world.model.lastError
            throw world.model.lastError
          }
          throw err
        }

        if (world.model.lastError instanceof ConfigurationError) {
          capturedConfigError = world.model.lastError
          throw world.model.lastError
        }

        for (const inv of allInvariants) {
          if (inv.exercised ? inv.exercised(run) : true) {
            exercisedSet.add(inv.name)
          }
        }

        if (targetInvariant !== null) {
          let v = targetInvariant.check(run, ctx)
          if (!v && targetInvariant.checkAsync && shouldRerun) {
            v = await targetInvariant.checkAsync(run, ctx)
          }
          if (v) {
            throw new Error(`[violation] ${v.invariant}: ${v.message}`)
          }
          return
        }

        for (const inv of activeInvariants) {
          let v = inv.check(run, ctx)
          if (!v && inv.checkAsync && shouldRerun) {
            v = await inv.checkAsync(run, ctx)
          }
          if (v) {
            targetInvariant = inv
            shrinkStartTime = performance.now()
            throw new Error(`[violation] ${v.invariant}: ${v.message}`)
          }
        }
      })

      const checkResult = await fc.check(prop, {
        seed: passSeed,
        numRuns: runsRemaining,
      })

      if (capturedConfigError) {
        throw capturedConfigError
      }
      if (world.model.lastError instanceof ConfigurationError) {
        throw world.model.lastError
      }

      const targetInv = targetInvariant as Invariant | null
      if (checkResult.failed && targetInv && checkResult.counterexample) {
        const shrinkMs =
          shrinkStartTime !== null
            ? Math.round(performance.now() - shrinkStartTime)
            : 0
        runsCompleted += checkResult.numRuns
        passIndex++

        const counterexample = checkResult.counterexample[0] as Scenario
        const rerun = async () => runScenario(world, config.agent, counterexample)
        const ctx: CheckContext = { tools, budget, rerun }
        const finalRun = await runScenario(world, config.agent, counterexample)

        let finalViolation = targetInv.check(finalRun, ctx)
        if (!finalViolation && targetInv.checkAsync) {
          finalViolation = await targetInv.checkAsync(finalRun, ctx)
        }
        if (!finalViolation) {
          finalViolation = {
            invariant: targetInv.name,
            message: 'invariant violated',
            step: 0,
            eventIndex: 0,
          }
        }

        const failure: Failure = {
          invariant: targetInv.name,
          message: finalViolation.message,
          seed: passSeed,
          path: checkResult.counterexamplePath ?? '',
          scenario: counterexample,
          run: finalRun,
          violation: finalViolation,
          story: renderStory(
            {
              invariant: targetInv.name,
              message: finalViolation.message,
              seed: passSeed,
              path: checkResult.counterexamplePath ?? '',
              run: finalRun,
              violation: finalViolation,
            },
            { color: false }
          ),
          shrinkMs,
        }

        const isKnown = knownUpstream.some((entry) => {
          if (entry.invariant !== failure.invariant) return false
          if (entry.matches) {
            return entry.matches({
              invariant: failure.invariant,
              run: failure.run,
              violation: failure.violation,
            })
          }
          const normFail = normalize(failure.scenario)
          const normEntry = normalize(entry.scenario)
          return JSON.stringify(normFail) === JSON.stringify(normEntry)
        })

        if (isKnown) {
          knownUpstreamFailures.push(failure)
        } else {
          failures.push(failure)
        }

        activeInvariants = activeInvariants.filter(
          (i) => i.name !== targetInv.name
        )
      } else {
        runsCompleted += checkResult.numRuns
        break
      }
    }

    let crashCoverage: { scenarios: number; crashPointsHit: number } | undefined
    if (config.search?.crashes) {
      const crashScenariosCount = config.search.crashScenarios ?? 10
      const sampled = fc.sample(scenarioArb, { seed, numRuns: crashScenariosCount })
      let totalPointsHit = 0
      for (const sc of sampled) {
        const sweepResult = await runCrashSweep(world, config.agent, sc, {
          tools,
          budget,
          invariants: allInvariants,
          seed,
        })
        totalPointsHit += sweepResult.crashPointsHit
        for (const failure of sweepResult.failures) {
          for (const inv of allInvariants) {
            if (inv.exercised ? inv.exercised(failure.run) : true) {
              exercisedSet.add(inv.name)
            }
          }
          const isKnown = knownUpstream.some((entry) => {
            if (entry.invariant !== failure.invariant) return false
            if (entry.matches) {
              return entry.matches({
                invariant: failure.invariant,
                run: failure.run,
                violation: failure.violation,
              })
            }
            const normFail = normalize(failure.scenario)
            const normEntry = normalize(entry.scenario)
            return JSON.stringify(normFail) === JSON.stringify(normEntry)
          })
          if (isKnown) {
            if (!knownUpstreamFailures.some((f) => f.invariant === failure.invariant)) {
              knownUpstreamFailures.push(failure)
            }
          } else {
            if (!failures.some((f) => f.invariant === failure.invariant)) {
              failures.push(failure)
            }
          }
        }
      }
      crashCoverage = {
        scenarios: sampled.length,
        crashPointsHit: totalPointsHit,
      }
    }

    const verdicts: Record<string, Verdict> = {}
    const violatedNames = new Set([
      ...failures.map((f) => f.invariant),
      ...knownUpstreamFailures.map((f) => f.invariant),
    ])

    for (const inv of allInvariants) {
      if (violatedNames.has(inv.name)) {
        verdicts[inv.name] = 'violated'
      } else if (exercisedSet.has(inv.name)) {
        verdicts[inv.name] = 'no-counterexample'
      } else {
        verdicts[inv.name] = 'not-exercised'
      }
    }

    const durationMs = Math.round(performance.now() - startTime)

    return {
      ok: failures.length === 0,
      seed,
      runs: runsCompleted,
      verdicts,
      failures,
      knownUpstream: knownUpstreamFailures,
      durationMs,
      ...(crashCoverage ? { crashCoverage } : {}),
    }
  } finally {
    world.dispose()
  }
}

export async function replay(
  config: ProveConfig & { seed: number; path: string }
): Promise<Failure | null> {
  const sampleAgent = await config.agent()
  const tools: ToolInfo[] = ((sampleAgent as any).tools ?? []).map(
    (t: any) => ({
      name: t.name,
      destructive: Boolean(t.destructive),
      parameters: t.parameters,
    })
  )

  const alphabet = deriveAlphabet(tools)
  const scenarioArb = scenarioArbitrary(alphabet, {
    maxSteps: config.maxSteps ?? 4,
    maxTurns: config.maxTurns ?? 4,
    reuseAgent: config.reuseAgent ?? false,
  })

  let counterexampleScenario: Scenario | null = null
  const dummyProp = fc.asyncProperty(scenarioArb, async (scenario) => {
    counterexampleScenario = scenario
    throw new Error('replaying')
  })

  await fc.check(dummyProp, {
    seed: config.seed,
    path: config.path,
    numRuns: 1,
    endOnFailure: true,
  })

  if (!counterexampleScenario) {
    return null
  }

  const failures = await replayScenario(config, counterexampleScenario)
  if (failures.length > 0) {
    const f = failures[0]
    return {
      ...f,
      seed: config.seed,
      path: config.path,
      story: renderStory(
        {
          ...f,
          seed: config.seed,
          path: config.path,
        },
        { color: false }
      ),
    }
  }
  return null
}

export async function replayScenario(
  config: ProveConfig,
  scenario: Scenario
): Promise<Failure[]> {
  const sampleAgent = await config.agent()
  const tools: ToolInfo[] = ((sampleAgent as any).tools ?? []).map(
    (t: any) => ({
      name: t.name,
      destructive: Boolean(t.destructive),
      parameters: t.parameters,
    })
  )

  const world = await createWorld({ dialects: config.dialect })
  try {
    const run = await runScenario(world, config.agent, scenario)
    const budget = { modelCallsPerRun: config.budget?.modelCallsPerRun ?? 30 }
    const rerun = async () => runScenario(world, config.agent, scenario)
    const ctx: CheckContext = { tools, budget, rerun }

    const allInvariants = config.invariants ?? defaultInvariants
    const failures: Failure[] = []

    for (const inv of allInvariants) {
      let v = inv.check(run, ctx)
      if (!v && inv.checkAsync) {
        v = await inv.checkAsync(run, ctx)
      }
      if (v) {
        failures.push({
          invariant: inv.name,
          message: v.message,
          seed: config.seed ?? 0,
          path: '',
          scenario,
          run,
          violation: v,
          story: renderStory(
            {
              invariant: inv.name,
              message: v.message,
              seed: config.seed ?? 0,
              path: '',
              run,
              violation: v,
            },
            { color: false }
          ),
        })
      }
    }

    return failures
  } finally {
    world.dispose()
  }
}
