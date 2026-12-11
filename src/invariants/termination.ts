import type { RecordedRun } from '../events.js'
import type { CheckContext, Invariant, Violation } from './types.js'

export const AGENT_MAX_ITERATIONS_REACHED = 'AGENT_MAX_ITERATIONS_REACHED'

export const VALID_STOP_STATUSES = new Set([
  'idle',
  'failed',
  'awaiting_user_input',
  'awaiting_user_confirmation',
])

export const stopsByItself: Invariant = {
  name: 'stops-by-itself',
  promise: 'Every run resolves in a valid stop status without hitting maxIterations.',
  source: 'docs/harness.md#termination',
  check(run: RecordedRun, _ctx: CheckContext): Violation | null {
    const stepCount = run.scenario?.steps?.length ?? 0
    const stepsToCheck: number[] = []

    if (stepCount > 0) {
      for (let s = 0; s < stepCount; s++) {
        stepsToCheck.push(s)
      }
    } else {
      // If scenario.steps is empty, collect all steps present in run.events
      const eventSteps = new Set<number>()
      for (const e of run.events) {
        eventSteps.add(e.step)
      }
      for (const s of Array.from(eventSteps).sort((a, b) => a - b)) {
        stepsToCheck.push(s)
      }
    }

    for (const step of stepsToCheck) {
      const runEndIdx = run.events.findIndex(
        (e) => e.type === 'run-end' && e.step === step
      )

      if (runEndIdx === -1) {
        return {
          invariant: 'stops-by-itself',
          message: `Step ${step} did not have a run-end event.`,
          step,
          eventIndex: run.events.length > 0 ? run.events.length : 0,
        }
      }

      const runEnd = run.events[runEndIdx]
      if (runEnd.type !== 'run-end') continue

      if (runEnd.errorCode === AGENT_MAX_ITERATIONS_REACHED) {
        return {
          invariant: 'stops-by-itself',
          message: `Step ${step} reached max iterations (${AGENT_MAX_ITERATIONS_REACHED}).`,
          step,
          eventIndex: runEndIdx,
        }
      }

      if (runEnd.status !== undefined) {
        if (!VALID_STOP_STATUSES.has(runEnd.status)) {
          return {
            invariant: 'stops-by-itself',
            message: `Step ${step} ended with invalid status "${runEnd.status}".`,
            step,
            eventIndex: runEndIdx,
          }
        }
      } else {
        // status is undefined: check if there was an early rejection error
        if (!runEnd.error) {
          return {
            invariant: 'stops-by-itself',
            message: `Step ${step} ended without a valid stop status or error.`,
            step,
            eventIndex: runEndIdx,
          }
        }
      }
    }

    return null
  },
  exercised(run: RecordedRun): boolean {
    return run.events.some((e) => e.type === 'run-end')
  },
}

export const respectsBudget: Invariant = {
  name: 'respects-budget',
  promise: 'Model calls per run stay within the configured budget.',
  source: 'docs/harness.md#budgets',
  check(run: RecordedRun, ctx: CheckContext): Violation | null {
    const budget = ctx.budget?.modelCallsPerRun ?? 30
    const stepCounts = new Map<number, number>()

    for (let i = 0; i < run.events.length; i++) {
      const event = run.events[i]
      if (event.type === 'model-call') {
        const count = (stepCounts.get(event.step) ?? 0) + 1
        stepCounts.set(event.step, count)

        if (count > budget) {
          return {
            invariant: 'respects-budget',
            message: `Step ${event.step} exceeded model call budget of ${budget} (call #${count}).`,
            step: event.step,
            eventIndex: i,
          }
        }
      }
    }

    return null
  },
  exercised(run: RecordedRun): boolean {
    return run.events.some((e) => e.type === 'model-call')
  },
}
