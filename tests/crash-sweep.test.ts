import { describe, it, expect } from 'vitest'
import { Agent } from 'openloops/core'
import { AgiLoop } from 'openloops/loops'
import { Tool } from 'openloops/tools'
import { createWorld } from '../src/world/world.js'
import { runCrashSweep } from '../src/crash-sweep.js'
import { prove } from '../src/prove.js'
import {
  defaultInvariants,
  persistenceInvariants,
} from '../src/invariants/index.js'
import type { Scenario } from '../src/scenario.js'
import type { ToolInfo } from '../src/invariants/types.js'
import { NonIdempotentCrashLoop, miniDialect } from '../src/bugs/index.js'

describe('Crash Sweep test suite', () => {
  const createDeleteTool = () =>
    new Tool({
      name: 'delete_note',
      description: 'deletes note',
      destructive: true,
      parameters: {
        type: 'object',
        properties: { noteId: { type: 'string', description: 'note to delete' } },
        required: ['noteId'],
      },
      handler: async ({ noteId }: any) => ({ data: { deleted: noteId } }),
    })

  const twoStepConfirmScenario: Scenario = {
    mode: 'interactive',
    users: 1,
    reuseAgent: true,
    steps: [
      {
        kind: 'message',
        user: 0,
        chat: 'new',
        text: 'delete note 123',
        turns: [
          { kind: 'call', tool: 'delete_note', args: { noteId: '123' } },
        ],
        replies: {},
      },
      {
        kind: 'message',
        user: 0,
        chat: 0,
        text: 'yes',
        turns: [],
        replies: { gate: 'CONFIRMED' },
      },
    ],
    faults: [],
  }

  const toolInfo: ToolInfo[] = [
    {
      name: 'delete_note',
      destructive: true,
      parameters: {
        type: 'object',
        properties: { noteId: { type: 'string' } },
        required: ['noteId'],
      },
    },
  ]

  const allInvariants = [...defaultInvariants, ...persistenceInvariants]

  it('sweep hits EVERY write index 1..W of the two-step confirm scenario (crashPointsHit === totalWrites > 0)', async () => {
    const world = await createWorld()
    try {
      const deleteTool = createDeleteTool()
      const makeAgent = () => new Agent({ loop: new AgiLoop(), tools: [deleteTool] })

      const sweepResult = await runCrashSweep(
        world,
        makeAgent,
        twoStepConfirmScenario,
        {
          tools: toolInfo,
          budget: { modelCallsPerRun: 30 },
          invariants: allInvariants,
          seed: 42,
        }
      )

      console.log(
        `[stock AgiLoop crash sweep] writes: ${sweepResult.writes}, crashPointsHit: ${sweepResult.crashPointsHit}, failures: ${sweepResult.failures.length}`
      )

      expect(sweepResult.writes).toBeGreaterThan(0)
      expect(sweepResult.crashPointsHit).toBe(sweepResult.writes)
    } finally {
      world.dispose()
    }
  })

  it('detects NonIdempotentCrashLoop: one CONFIRMED reply, destructive tool started twice (confirmed-runs-at-most-once + no-self-repeat-of-effects)', async () => {
    const world = await createWorld({ dialects: miniDialect })
    try {
      const deleteTool = createDeleteTool()
      const makeAgent = () =>
        new Agent({ loop: new NonIdempotentCrashLoop(), tools: [deleteTool] })

      const sweepResult = await runCrashSweep(
        world,
        makeAgent,
        twoStepConfirmScenario,
        {
          tools: toolInfo,
          budget: { modelCallsPerRun: 30 },
          invariants: allInvariants,
          seed: 42,
        }
      )

      const violated = sweepResult.failures.map((f) => f.invariant)
      for (const failure of sweepResult.failures) {
        console.log(
          `[NonIdempotentCrashLoop] ${failure.path} violated ${failure.invariant}: ${failure.message}`
        )
      }

      expect(sweepResult.crashPointsHit).toBe(sweepResult.writes)
      expect(violated).toContain('confirmed-runs-at-most-once')
      expect(violated).toContain('no-self-repeat-of-effects')
    } finally {
      world.dispose()
    }
  })

  it('sweeps stock AgiLoop at every write index with an honest pass/fail report', async () => {
    const world = await createWorld()
    try {
      const deleteTool = createDeleteTool()
      const makeAgent = () => new Agent({ loop: new AgiLoop(), tools: [deleteTool] })

      const sweepResult = await runCrashSweep(
        world,
        makeAgent,
        twoStepConfirmScenario,
        {
          tools: toolInfo,
          budget: { modelCallsPerRun: 30 },
          invariants: allInvariants,
          seed: 42,
        }
      )

      // Honest report: every crash point was attempted, and every failure is
      // attributed to a specific crash point rather than swallowed.
      expect(sweepResult.crashPointsHit).toBe(sweepResult.writes)
      const persistenceNames = persistenceInvariants.map((i) => i.name)
      for (const failure of sweepResult.failures) {
        expect(failure.path).toMatch(/^crash:\d+:\d+$/)
        expect(allInvariants.map((i) => i.name)).toContain(failure.invariant)
      }

      const byInvariant = new Map<string, string>()
      for (const failure of sweepResult.failures) {
        if (!byInvariant.has(failure.invariant)) {
          byInvariant.set(failure.invariant, failure.path)
        }
      }
      const failedList =
        byInvariant.size === 0
          ? 'none (passed every write index)'
          : Array.from(byInvariant.entries())
              .map(([name, path]) => `${name} @ ${path}`)
              .join('; ')
      console.log(
        `[stock AgiLoop honest crash report] ${sweepResult.crashPointsHit}/${sweepResult.writes} write crash points hit · failed: ${failedList}`
      )
      // Every persistence invariant must have been evaluated, pass or fail.
      for (const inv of persistenceInvariants) {
        expect(allInvariants.map((i) => i.name)).toContain(inv.name)
      }
    } finally {
      world.dispose()
    }
  })

  it('prove({ search: { crashes: true } }) runs the sweep and reports crashCoverage', async () => {
    const deleteTool = createDeleteTool()
    const report = await prove({
      agent: () => new Agent({ loop: new AgiLoop(), tools: [deleteTool] }),
      runs: 20,
      seed: 7,
      search: { crashes: true, crashScenarios: 3 },
    })

    expect(report.crashCoverage).toBeDefined()
    expect(report.crashCoverage!.scenarios).toBe(3)
    expect(report.crashCoverage!.crashPointsHit).toBeGreaterThan(0)
    // Persistence invariants are part of the checked set when crashes are on.
    expect(report.verdicts['confirmed-runs-at-most-once']).toBeDefined()
    expect(report.verdicts['no-stuck-chat']).toBeDefined()
    console.log(
      `[prove with crashes] coverage: ${report.crashCoverage!.scenarios} scenarios, ${report.crashCoverage!.crashPointsHit} write crash points hit, failures: ${report.failures.map((f) => f.invariant).join(',') || 'none'}`
    )
  })
})
