import type { World } from './world/world.js'
import type { Scenario } from './scenario.js'
import { runScenario, type AgentFactory } from './runner.js'
import type { CheckContext, Invariant, ToolInfo } from './invariants/types.js'
import type { Failure } from './prove.js'
import { renderStory } from './report/story.js'

export interface CrashSweepResult {
  writes: number
  crashPointsHit: number
  failures: Failure[]
}

export async function runCrashSweep(
  world: World,
  makeAgent: AgentFactory,
  scenario: Scenario,
  ctx: {
    tools: ToolInfo[]
    budget: { modelCallsPerRun: number }
    invariants: Invariant[]
    seed?: number
    configPath?: string
  }
): Promise<CrashSweepResult> {
  // 1. Run crash-free baseline to count writes per step
  const stepWrites: number[] = Array.from(
    { length: scenario.steps.length },
    () => 0
  )
  const originalOnWrite = world.mongo.onWrite

  world.mongo.onWrite = (info) => {
    originalOnWrite?.(info)
    if (world.step >= 0 && world.step < stepWrites.length) {
      stepWrites[world.step]++
    }
  }

  const baselineScenario: Scenario = {
    ...scenario,
    faults: (scenario.faults ?? []).filter((f) => f.kind !== 'crash'),
  }

  try {
    await runScenario(world, makeAgent, baselineScenario)
  } finally {
    world.mongo.onWrite = originalOnWrite
  }

  const totalWrites = stepWrites.reduce((sum, w) => sum + w, 0)
  let crashPointsHit = 0
  const failures: Failure[] = []
  const seenViolations = new Set<string>()

  // 2. For every step s with W_s > 0, for every atWrite = 1 .. W_s
  for (let s = 0; s < scenario.steps.length; s++) {
    const W_s = stepWrites[s]
    for (let atWrite = 1; atWrite <= W_s; atWrite++) {
      crashPointsHit++
      const crashScenario: Scenario = {
        ...scenario,
        faults: [
          ...(scenario.faults ?? []).filter((f) => f.kind !== 'crash'),
          { kind: 'crash', atWrite, step: s },
        ],
      }

      const rerun = async () => runScenario(world, makeAgent, crashScenario)
      const run = await rerun()
      const checkCtx: CheckContext = {
        tools: ctx.tools,
        budget: ctx.budget,
        rerun,
      }

      for (const inv of ctx.invariants) {
        if (seenViolations.has(inv.name)) {
          continue
        }

        let v = inv.check(run, checkCtx)
        if (!v && inv.checkAsync) {
          v = await inv.checkAsync(run, checkCtx)
        }

        if (v) {
          // First failure per invariant: record it, then keep checking the
          // remaining invariants against this same crash point.
          seenViolations.add(inv.name)
          failures.push({
            invariant: inv.name,
            message: v.message,
            seed: ctx.seed ?? 0,
            path: `crash:${s}:${atWrite}`,
            scenario: crashScenario,
            run,
            violation: v,
            story: renderStory(
              {
                invariant: inv.name,
                message: v.message,
                seed: ctx.seed ?? 0,
                path: `crash:${s}:${atWrite}`,
                run,
                violation: v,
                configPath: ctx.configPath,
              },
              { color: false }
            ),
          })
        }
      }
    }
  }

  return {
    writes: totalWrites,
    crashPointsHit,
    failures,
  }
}
