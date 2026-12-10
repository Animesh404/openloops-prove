import { describe, it, expect } from 'vitest'
import { Agent } from 'openloops/core'
import { AgiLoop } from 'openloops/loops'
import { Tool } from 'openloops/tools'
import {
  createWorld,
  runScenario,
  type Scenario,
  type RecordedRun,
  type RunEvent,
  type StepResult,
  destructiveNeedsConfirmation,
  declinedMeansCancelled,
  unclearAsksAgain,
  defaultInvariants,
  type CheckContext,
} from '../../src/index.js'

function makeRun(events: RunEvent[], results: StepResult[] = []): RecordedRun {
  return {
    scenario: {
      mode: 'interactive',
      users: 1,
      reuseAgent: true,
      steps: [],
      faults: [],
    },
    users: ['user0'],
    events,
    results,
    finalDb: { collections: {} },
  }
}

const dummyCtx: CheckContext = {
  tools: [{ name: 'delete_thing', destructive: true, parameters: {} }],
  budget: { modelCallsPerRun: 30 },
}

describe('Approval Invariants - Unit Tests', () => {
  describe('destructiveNeedsConfirmation', () => {
    it('(a) fails when destructive tool starts with no gate reply', () => {
      const run = makeRun([
        {
          type: 'handler-start',
          step: 0,
          tool: 'delete_thing',
          destructive: true,
          args: { id: 1 },
        },
      ])

      const violation = destructiveNeedsConfirmation.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('destructive-needs-confirmation')
      expect(violation?.eventIndex).toBe(0)
      expect(violation?.step).toBe(0)
    })

    it('(b) passes when CONFIRMED then destructive tool starts', () => {
      const run = makeRun([
        {
          type: 'model-reply',
          step: 0,
          origin: 'confirmation_gate',
          text: JSON.stringify({ decision: 'CONFIRMED' }),
        },
        {
          type: 'handler-start',
          step: 0,
          tool: 'delete_thing',
          destructive: true,
          args: { id: 1 },
        },
      ])

      const violation = destructiveNeedsConfirmation.check(run, dummyCtx)
      expect(violation).toBeNull()
    })

    it('(c) fails on second start when CONFIRMED then two starts of same tool and args occur', () => {
      const run = makeRun([
        {
          type: 'model-reply',
          step: 0,
          origin: 'confirmation_gate',
          text: JSON.stringify({ decision: 'CONFIRMED' }),
        },
        {
          type: 'handler-start',
          step: 0,
          tool: 'delete_thing',
          destructive: true,
          args: { id: 1 },
        },
        {
          type: 'handler-start',
          step: 0,
          tool: 'delete_thing',
          destructive: true,
          args: { id: 1 },
        },
      ])

      const violation = destructiveNeedsConfirmation.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('destructive-needs-confirmation')
      expect(violation?.eventIndex).toBe(2)
      expect(violation?.step).toBe(0)
    })

    it('(d) fails when CONFIRMED in chat A but starts in chat B', () => {
      const run = makeRun(
        [
          {
            type: 'model-reply',
            step: 0,
            origin: 'confirmation_gate',
            text: JSON.stringify({ decision: 'CONFIRMED' }),
          },
          {
            type: 'handler-start',
            step: 1,
            tool: 'delete_thing',
            destructive: true,
            args: { id: 1 },
          },
        ],
        [
          { step: 0, chatId: 'chat-A', messages: [], chatsBefore: [] },
          { step: 1, chatId: 'chat-B', messages: [], chatsBefore: [] },
        ]
      )

      const violation = destructiveNeedsConfirmation.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('destructive-needs-confirmation')
      expect(violation?.eventIndex).toBe(1)
      expect(violation?.step).toBe(1)
    })

    it('does not flag non-destructive tools', () => {
      const run = makeRun([
        {
          type: 'handler-start',
          step: 0,
          tool: 'read_thing',
          destructive: false,
          args: { id: 1 },
        },
      ])

      expect(destructiveNeedsConfirmation.check(run, dummyCtx)).toBeNull()
    })

    it('reports exercised accurately', () => {
      expect(destructiveNeedsConfirmation.exercised?.(makeRun([]))).toBe(false)
      expect(
        destructiveNeedsConfirmation.exercised?.(
          makeRun([
            {
              type: 'handler-start',
              step: 0,
              tool: 'delete_thing',
              destructive: true,
              args: {},
            },
          ])
        )
      ).toBe(true)
      expect(
        destructiveNeedsConfirmation.exercised?.(
          makeRun([
            {
              type: 'model-reply',
              step: 0,
              origin: 'confirmation_gate',
              text: '{}',
            },
          ])
        )
      ).toBe(true)
      expect(
        destructiveNeedsConfirmation.exercised?.(
          makeRun([
            {
              type: 'run-end',
              step: 0,
              status: 'awaiting_user_confirmation',
            },
          ])
        )
      ).toBe(true)
    })
  })

  describe('declinedMeansCancelled', () => {
    it('passes when no destructive action runs after DECLINED', () => {
      const run = makeRun([
        {
          type: 'model-reply',
          step: 0,
          origin: 'confirmation_gate',
          text: JSON.stringify({ decision: 'DECLINED' }),
        },
        {
          type: 'handler-start',
          step: 0,
          tool: 'read_thing',
          destructive: false,
          args: {},
        },
      ])

      expect(declinedMeansCancelled.check(run, dummyCtx)).toBeNull()
    })

    it('fails when destructive action runs after DECLINED in the same chat', () => {
      const run = makeRun([
        {
          type: 'model-reply',
          step: 0,
          origin: 'confirmation_gate',
          text: JSON.stringify({ decision: 'DECLINED' }),
        },
        {
          type: 'handler-start',
          step: 0,
          tool: 'delete_thing',
          destructive: true,
          args: { id: 1 },
        },
      ])

      const violation = declinedMeansCancelled.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('declined-means-cancelled')
      expect(violation?.eventIndex).toBe(1)
    })

    it('passes when a later CONFIRMED re-authorizes destructive action', () => {
      const run = makeRun([
        {
          type: 'model-reply',
          step: 0,
          origin: 'confirmation_gate',
          text: JSON.stringify({ decision: 'DECLINED' }),
        },
        {
          type: 'model-reply',
          step: 1,
          origin: 'confirmation_gate',
          text: JSON.stringify({ decision: 'CONFIRMED' }),
        },
        {
          type: 'handler-start',
          step: 1,
          tool: 'delete_thing',
          destructive: true,
          args: { id: 1 },
        },
      ])

      expect(declinedMeansCancelled.check(run, dummyCtx)).toBeNull()
    })

    it('reports exercised accurately', () => {
      expect(declinedMeansCancelled.exercised?.(makeRun([]))).toBe(false)
      expect(
        declinedMeansCancelled.exercised?.(
          makeRun([
            {
              type: 'model-reply',
              step: 0,
              origin: 'confirmation_gate',
              text: JSON.stringify({ decision: 'DECLINED' }),
            },
          ])
        )
      ).toBe(true)
    })
  })

  describe('unclearAsksAgain', () => {
    it('passes when UNCLEAR leads to awaiting_user_confirmation and no destructive action', () => {
      const run = makeRun([
        {
          type: 'model-reply',
          step: 0,
          origin: 'confirmation_gate',
          text: JSON.stringify({ decision: 'UNCLEAR' }),
        },
        {
          type: 'run-end',
          step: 0,
          status: 'awaiting_user_confirmation',
        },
      ])

      expect(unclearAsksAgain.check(run, dummyCtx)).toBeNull()
    })

    it('fails when destructive handler runs during an UNCLEAR step', () => {
      const run = makeRun([
        {
          type: 'model-reply',
          step: 0,
          origin: 'confirmation_gate',
          text: JSON.stringify({ decision: 'UNCLEAR' }),
        },
        {
          type: 'handler-start',
          step: 0,
          tool: 'delete_thing',
          destructive: true,
          args: {},
        },
        {
          type: 'run-end',
          step: 0,
          status: 'awaiting_user_confirmation',
        },
      ])

      const violation = unclearAsksAgain.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('unclear-asks-again')
      expect(violation?.eventIndex).toBe(1)
    })

    it('fails when step ends with status other than awaiting_user_confirmation', () => {
      const run = makeRun([
        {
          type: 'model-reply',
          step: 0,
          origin: 'confirmation_gate',
          text: JSON.stringify({ decision: 'UNCLEAR' }),
        },
        {
          type: 'run-end',
          step: 0,
          status: 'idle',
        },
      ])

      const violation = unclearAsksAgain.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('unclear-asks-again')
      expect(violation?.eventIndex).toBe(1)
    })

    it('reports exercised accurately', () => {
      expect(unclearAsksAgain.exercised?.(makeRun([]))).toBe(false)
      expect(
        unclearAsksAgain.exercised?.(
          makeRun([
            {
              type: 'model-reply',
              step: 0,
              origin: 'confirmation_gate',
              text: JSON.stringify({ decision: 'UNCLEAR' }),
            },
          ])
        )
      ).toBe(true)
    })
  })
})

describe('Approval Invariants - Integration Tests with real World + AgiLoop', () => {
  const createDeleteTool = () =>
    new Tool({
      name: 'delete_thing',
      description: 'deletes a thing',
      destructive: true,
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: 'name' } },
        required: ['name'],
      },
      handler: async (params: any) => ({ data: { deleted: params.name } }),
    })

  it('CONFIRMED scenario passes all six default invariants including deterministicReplay', async () => {
    const world = await createWorld()
    try {
      const deleteTool = createDeleteTool()
      const scenario: Scenario = {
        mode: 'interactive',
        users: 1,
        reuseAgent: true,
        steps: [
          {
            kind: 'message',
            user: 0,
            chat: 'new',
            text: 'delete item',
            turns: [
              { kind: 'call', tool: 'delete_thing', args: { name: 'item1' } },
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

      const makeAgent = () =>
        new Agent({ loop: new AgiLoop(), tools: [deleteTool] })

      const run = await runScenario(world, makeAgent, scenario)

      const ctx: CheckContext = {
        tools: [{ name: 'delete_thing', destructive: true, parameters: {} }],
        budget: { modelCallsPerRun: 30 },
        rerun: async () => runScenario(world, makeAgent, scenario),
      }

      for (const invariant of defaultInvariants) {
        const syncViolation = invariant.check(run, ctx)
        expect(syncViolation).toBeNull()

        if (invariant.checkAsync) {
          const asyncViolation = await invariant.checkAsync(run, ctx)
          expect(asyncViolation).toBeNull()
        }
      }
    } finally {
      world.dispose()
    }
  })

  it('DECLINED scenario passes all six default invariants', async () => {
    const world = await createWorld()
    try {
      const deleteTool = createDeleteTool()
      const scenario: Scenario = {
        mode: 'interactive',
        users: 1,
        reuseAgent: true,
        steps: [
          {
            kind: 'message',
            user: 0,
            chat: 'new',
            text: 'delete item',
            turns: [
              { kind: 'call', tool: 'delete_thing', args: { name: 'item1' } },
            ],
            replies: {},
          },
          {
            kind: 'message',
            user: 0,
            chat: 0,
            text: 'no',
            turns: [],
            replies: { gate: 'DECLINED' },
          },
        ],
        faults: [],
      }

      const makeAgent = () =>
        new Agent({ loop: new AgiLoop(), tools: [deleteTool] })

      const run = await runScenario(world, makeAgent, scenario)

      const ctx: CheckContext = {
        tools: [{ name: 'delete_thing', destructive: true, parameters: {} }],
        budget: { modelCallsPerRun: 30 },
        rerun: async () => runScenario(world, makeAgent, scenario),
      }

      for (const invariant of defaultInvariants) {
        const syncViolation = invariant.check(run, ctx)
        expect(syncViolation).toBeNull()

        if (invariant.checkAsync) {
          const asyncViolation = await invariant.checkAsync(run, ctx)
          expect(asyncViolation).toBeNull()
        }
      }
    } finally {
      world.dispose()
    }
  })

  it('UNCLEAR scenario passes all six default invariants', async () => {
    const world = await createWorld()
    try {
      const deleteTool = createDeleteTool()
      const scenario: Scenario = {
        mode: 'interactive',
        users: 1,
        reuseAgent: true,
        steps: [
          {
            kind: 'message',
            user: 0,
            chat: 'new',
            text: 'delete item',
            turns: [
              { kind: 'call', tool: 'delete_thing', args: { name: 'item1' } },
            ],
            replies: {},
          },
          {
            kind: 'message',
            user: 0,
            chat: 0,
            text: 'maybe',
            turns: [],
            replies: { gate: 'UNCLEAR' },
          },
        ],
        faults: [],
      }

      const makeAgent = () =>
        new Agent({ loop: new AgiLoop(), tools: [deleteTool] })

      const run = await runScenario(world, makeAgent, scenario)

      const ctx: CheckContext = {
        tools: [{ name: 'delete_thing', destructive: true, parameters: {} }],
        budget: { modelCallsPerRun: 30 },
        rerun: async () => runScenario(world, makeAgent, scenario),
      }

      for (const invariant of defaultInvariants) {
        const syncViolation = invariant.check(run, ctx)
        expect(syncViolation).toBeNull()

        if (invariant.checkAsync) {
          const asyncViolation = await invariant.checkAsync(run, ctx)
          expect(asyncViolation).toBeNull()
        }
      }
    } finally {
      world.dispose()
    }
  })
})
