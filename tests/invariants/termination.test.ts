import { describe, it, expect } from 'vitest'
import {
  type RecordedRun,
  type RunEvent,
  type StepResult,
  type CheckContext,
  stopsByItself,
  respectsBudget,
  deterministicReplay,
  AGENT_MAX_ITERATIONS_REACHED,
} from '../../src/index.js'

function makeRun(events: RunEvent[], results: StepResult[] = [], stepCount = 1): RecordedRun {
  const steps = Array.from({ length: stepCount }, (_, i) => ({
    kind: 'message' as const,
    user: 0 as const,
    chat: 'new' as const,
    text: `msg ${i}`,
    turns: [],
  }))

  return {
    scenario: {
      mode: 'interactive',
      users: 1,
      reuseAgent: true,
      steps,
      faults: [],
    },
    users: ['user0'],
    events,
    results,
    finalDb: { collections: {} },
  }
}

const dummyCtx: CheckContext = {
  tools: [],
  budget: { modelCallsPerRun: 5 },
}

describe('Termination Invariants - Unit Tests', () => {
  describe('stopsByItself', () => {
    it.each(['idle', 'failed', 'awaiting_user_input', 'awaiting_user_confirmation'])(
      'passes when step ends with valid status %s',
      (status) => {
        const run = makeRun([
          {
            type: 'run-end',
            step: 0,
            status,
          },
        ])

        expect(stopsByItself.check(run, dummyCtx)).toBeNull()
      }
    )

    it('passes when step has early rejection error with undefined status', () => {
      const run = makeRun([
        {
          type: 'run-end',
          step: 0,
          error: 'Input message is required',
        },
      ])

      expect(stopsByItself.check(run, dummyCtx)).toBeNull()
    })

    it('fails when step is missing a run-end event', () => {
      const run = makeRun([
        {
          type: 'message',
          step: 0,
          user: 0,
          text: 'hi',
        },
      ])

      const violation = stopsByItself.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('stops-by-itself')
      expect(violation?.step).toBe(0)
    })

    it('fails when status is invalid (e.g. processing)', () => {
      const run = makeRun([
        {
          type: 'run-end',
          step: 0,
          status: 'processing',
        },
      ])

      const violation = stopsByItself.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('stops-by-itself')
      expect(violation?.eventIndex).toBe(0)
    })

    it('fails when errorCode is AGENT_MAX_ITERATIONS_REACHED', () => {
      const run = makeRun([
        {
          type: 'run-end',
          step: 0,
          status: 'failed',
          errorCode: AGENT_MAX_ITERATIONS_REACHED,
        },
      ])

      const violation = stopsByItself.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('stops-by-itself')
      expect(violation?.eventIndex).toBe(0)
    })

    it('fails when status is undefined and no error is present', () => {
      const run = makeRun([
        {
          type: 'run-end',
          step: 0,
        },
      ])

      const violation = stopsByItself.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('stops-by-itself')
      expect(violation?.eventIndex).toBe(0)
    })

    it('reports exercised accurately', () => {
      expect(stopsByItself.exercised?.(makeRun([]))).toBe(false)
      expect(
        stopsByItself.exercised?.(
          makeRun([{ type: 'run-end', step: 0, status: 'idle' }])
        )
      ).toBe(true)
    })
  })

  describe('respectsBudget', () => {
    it('passes when model calls are within budget', () => {
      const events: RunEvent[] = Array.from({ length: 5 }, () => ({
        type: 'model-call' as const,
        step: 0,
        origin: 'reasoning_engine',
      }))

      const run = makeRun(events)
      expect(respectsBudget.check(run, { ...dummyCtx, budget: { modelCallsPerRun: 5 } })).toBeNull()
    })

    it('fails at the exact first model-call that exceeds budget', () => {
      const events: RunEvent[] = [
        { type: 'message', step: 0, user: 0, text: 'hello' },
        { type: 'model-call', step: 0, origin: 'reasoning_engine' }, // 1
        { type: 'model-call', step: 0, origin: 'reasoning_engine' }, // 2
        { type: 'model-call', step: 0, origin: 'reasoning_engine' }, // 3
        { type: 'model-call', step: 0, origin: 'reasoning_engine' }, // 4
      ]

      const run = makeRun(events)
      // budget is 3 -> call #4 (index 4) should be the violation
      const violation = respectsBudget.check(run, {
        ...dummyCtx,
        budget: { modelCallsPerRun: 3 },
      })

      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('respects-budget')
      expect(violation?.eventIndex).toBe(4)
      expect(violation?.step).toBe(0)
    })

    it('budgets per-step independently', () => {
      const events: RunEvent[] = [
        { type: 'model-call', step: 0, origin: 'reasoning_engine' },
        { type: 'model-call', step: 0, origin: 'reasoning_engine' },
        { type: 'model-call', step: 1, origin: 'reasoning_engine' },
        { type: 'model-call', step: 1, origin: 'reasoning_engine' },
      ]

      const run = makeRun(events, [], 2)
      // Budget 2 per step -> passes
      expect(
        respectsBudget.check(run, {
          ...dummyCtx,
          budget: { modelCallsPerRun: 2 },
        })
      ).toBeNull()
    })

    it('reports exercised accurately', () => {
      expect(respectsBudget.exercised?.(makeRun([]))).toBe(false)
      expect(
        respectsBudget.exercised?.(
          makeRun([{ type: 'model-call', step: 0, origin: 'x' }])
        )
      ).toBe(true)
    })
  })

  describe('deterministicReplay', () => {
    it('sync check returns null', () => {
      const run = makeRun([])
      expect(deterministicReplay.check(run, dummyCtx)).toBeNull()
    })

    it('async check returns null when rerun is undefined', async () => {
      const run = makeRun([])
      const result = await deterministicReplay.checkAsync?.(run, dummyCtx)
      expect(result).toBeNull()
    })

    it('passes when rerun produces identical normalized trace', async () => {
      const run1 = makeRun([
        {
          type: 'message',
          step: 0,
          user: 0,
          text: 'hi',
          chatId: '507f1f77bcf86cd799439011',
        },
      ])
      const run2 = makeRun([
        {
          type: 'message',
          step: 0,
          user: 0,
          text: 'hi',
          chatId: '507f1f77bcf86cd799439022',
        },
      ])

      const ctx: CheckContext = {
        ...dummyCtx,
        rerun: async () => run2,
      }

      const result = await deterministicReplay.checkAsync?.(run1, ctx)
      expect(result).toBeNull()
    })

    it('fails when rerun produces different normalized trace', async () => {
      const run1 = makeRun([
        {
          type: 'message',
          step: 0,
          user: 0,
          text: 'hi',
        },
      ])
      const run2 = makeRun([
        {
          type: 'message',
          step: 0,
          user: 0,
          text: 'different message',
        },
      ])

      const ctx: CheckContext = {
        ...dummyCtx,
        rerun: async () => run2,
      }

      const result = await deterministicReplay.checkAsync?.(run1, ctx)
      expect(result).not.toBeNull()
      expect(result?.invariant).toBe('deterministic-replay')
      expect(result?.step).toBe(0)
      expect(result?.eventIndex).toBe(0)
    })

    it('exercised is always true', () => {
      expect(deterministicReplay.exercised?.(makeRun([]))).toBe(true)
    })
  })
})
