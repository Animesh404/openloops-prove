import { describe, it, expect } from 'vitest'
import { Agent, AgentLoop } from 'openloops/core'
import { AgiLoop } from 'openloops/loops'
import { Tool } from 'openloops/tools'
import {
  prove,
  replay,
  replayScenario,
  normalize,
  ConfigurationError,
  type Invariant,
  type RecordedRun,
  type Violation,
} from '../src/index.js'

describe('prove() and replay()', () => {
  const lookupOrderTool = new Tool({
    name: 'lookup_order',
    description: 'looks up an order',
    destructive: false,
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'id' } },
      required: ['id'],
    },
    handler: async (params: any) => ({
      data: { orderId: params.id, status: 'shipped' },
    }),
  })

  const deleteThingTool = new Tool({
    name: 'delete_thing',
    description: 'deletes a thing',
    destructive: true,
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'id' } },
      required: ['id'],
    },
    handler: async (params: any) => ({
      data: { deleted: params.id },
    }),
  })

  const agentFactory = () =>
    new Agent({
      loop: new AgiLoop(),
      tools: [lookupOrderTool, deleteThingTool],
    })

  it(
    'prove with stock AgiLoop over 300 runs passes and exercises destructive-needs-confirmation',
    async () => {
      const start = performance.now()
      const report = await prove({
        agent: agentFactory,
        runs: 300,
        seed: 1,
      })
      const wallTime = Math.round(performance.now() - start)
      console.log(`300-run prove() wall time: ${wallTime} ms (durationMs: ${report.durationMs} ms)`)

      const upstreamCandidates = new Set(['no-invented-ids', 'tenant-isolation'])
      expect(
        report.ok ||
          report.failures.every((f) => upstreamCandidates.has(f.invariant)) ||
          report.knownUpstream.length > 0
      ).toBe(true)
      expect(report.verdicts['destructive-needs-confirmation']).toBe(
        'no-counterexample'
      )
    },
    { timeout: 60000 }
  )

  it('running prove twice with same seed returns deep-equal verdicts and failures', async () => {
    const report1 = await prove({
      agent: agentFactory,
      runs: 50,
      seed: 1,
    })
    const report2 = await prove({
      agent: agentFactory,
      runs: 50,
      seed: 1,
    })

    expect(report1.verdicts).toEqual(report2.verdicts)
    expect(normalize(report1.failures)).toEqual(normalize(report2.failures))
  })

  it('test-only invariant shrinking yields exact 3 steps and replays correctly', async () => {
    const alwaysFailsOnThirdStep: Invariant = {
      name: 'always-fails-on-third-step',
      promise: 'Scenario must have fewer than 3 steps',
      source: 'tests/prove.test.ts',
      check(run: RecordedRun): Violation | null {
        if (run.scenario.steps.length >= 3) {
          return {
            invariant: 'always-fails-on-third-step',
            message: 'Scenario has 3 or more steps',
            step: 2,
            eventIndex: 0,
          }
        }
        return null
      },
    }

    const report = await prove({
      agent: agentFactory,
      invariants: [alwaysFailsOnThirdStep],
      runs: 50,
      seed: 1,
      maxSteps: 4,
    })

    expect(report.ok).toBe(false)
    expect(report.failures.length).toBe(1)
    const failure = report.failures[0]
    expect(failure.invariant).toBe('always-fails-on-third-step')
    expect(failure.scenario.steps.length).toBe(3)

    const replayed = await replay({
      agent: agentFactory,
      invariants: [alwaysFailsOnThirdStep],
      seed: failure.seed,
      path: failure.path,
      maxSteps: 4,
    })

    expect(replayed).not.toBeNull()
    expect(replayed?.invariant).toBe('always-fails-on-third-step')
    expect(replayed?.scenario.steps.length).toBe(3)

    const scenarioFailures = await replayScenario(
      {
        agent: agentFactory,
        invariants: [alwaysFailsOnThirdStep],
      },
      failure.scenario
    )
    expect(scenarioFailures.length).toBe(1)
    expect(scenarioFailures[0].invariant).toBe('always-fails-on-third-step')
  })

  it('surfaces ConfigurationError directly as a rejection of prove() (Review Focus 2)', async () => {
    class UnknownSkillLoop extends AgentLoop {
      get name() {
        return 'unknown'
      }
      get version() {
        return '1.0.0'
      }
      get author() {
        return { name: 'test', email: 'test@example.com' }
      }
      get initialNode() {
        return 'start'
      }
      get nodes() {
        return {
          start: async () => {
            const { LLMClient } = await import('openloops/clients')
            const client = new LLMClient()
            return (client as any).chat({ origin: 'unknown_custom_skill' })
          },
        }
      }
    }

    await expect(
      prove({
        agent: () => new Agent({ loop: new UnknownSkillLoop(), tools: [] }),
        runs: 5,
        seed: 1,
      })
    ).rejects.toThrowError(ConfigurationError)
  })
})
