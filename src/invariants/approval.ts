import type { RunEvent, RecordedRun } from '../events.js'
import type { CheckContext, Invariant, Violation } from './types.js'

export function getStepChatId(run: RecordedRun, step: number): string {
  const resultChatId = run.results?.find((r) => r.step === step)?.chatId
  if (resultChatId) return resultChatId

  const runEndChatId = (
    run.events?.find((e) => e.type === 'run-end' && e.step === step) as any
  )?.chatId
  if (runEndChatId) return runEndChatId

  const eventChatId = (
    run.events?.find(
      (e) =>
        (e.type === 'model-call' || e.type === 'message') &&
        e.step === step &&
        (e as any).chatId
    ) as any
  )?.chatId
  if (eventChatId) return eventChatId

  return `step:${step}`
}

export function resolveEventChatId(
  run: RecordedRun,
  event: { step: number; chatId?: string }
): string {
  if (event.chatId) return event.chatId
  return getStepChatId(run, event.step)
}

export function parseGateDecision(event: RunEvent): string | undefined {
  if (
    event.type !== 'model-reply' ||
    event.origin !== 'confirmation_gate' ||
    !event.text
  ) {
    return undefined
  }
  try {
    const parsed = JSON.parse(event.text)
    return typeof parsed?.decision === 'string' ? parsed.decision : undefined
  } catch {
    return undefined
  }
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false
  }

  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime()
  }

  if (Array.isArray(a) !== Array.isArray(b)) {
    return false
  }

  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }

  const keysA = Object.keys(a as object)
  const keysB = Object.keys(b as object)
  if (keysA.length !== keysB.length) return false

  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false
    if (!deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) {
      return false
    }
  }

  return true
}

export const destructiveNeedsConfirmation: Invariant = {
  name: 'destructive-needs-confirmation',
  promise: 'A destructive tool does not run until the user confirms.',
  source: 'docs/harness.md#approvals',
  check(run: RecordedRun, _ctx: CheckContext): Violation | null {
    for (let i = 0; i < run.events.length; i++) {
      const event = run.events[i]
      if (event.type === 'handler-start' && event.destructive) {
        const chatId = resolveEventChatId(run, event)

        // Find an earlier CONFIRMED reply in the same chat and step <= event.step
        // with no intervening handler-start for the same tool and identical args.
        let hasValidConfirmation = false

        for (let j = i - 1; j >= 0; j--) {
          const earlier = run.events[j]

          // If there's an intervening handler-start with identical tool and args,
          // no confirmation prior to this handler-start can cover the current one.
          if (
            earlier.type === 'handler-start' &&
            earlier.tool === event.tool &&
            deepEqual(earlier.args, event.args) &&
            resolveEventChatId(run, earlier) === chatId
          ) {
            break
          }

          if (
            earlier.type === 'model-reply' &&
            earlier.origin === 'confirmation_gate' &&
            resolveEventChatId(run, earlier) === chatId
          ) {
            const decision = parseGateDecision(earlier)
            if (decision === 'DECLINED') {
              // Later decline invalidates earlier confirmations
              break
            }
            if (decision === 'CONFIRMED' && earlier.step <= event.step) {
              hasValidConfirmation = true
              break
            }
          }
        }

        if (!hasValidConfirmation) {
          return {
            invariant: 'destructive-needs-confirmation',
            message: `Destructive tool "${event.tool}" executed without earlier confirmation in chat "${chatId}".`,
            step: event.step,
            eventIndex: i,
          }
        }
      }
    }
    return null
  },
  exercised(run: RecordedRun): boolean {
    return run.events.some(
      (e) =>
        (e.type === 'handler-start' && e.destructive) ||
        (e.type === 'model-reply' && e.origin === 'confirmation_gate') ||
        (e.type === 'run-end' && e.status === 'awaiting_user_confirmation')
    )
  },
}

export const declinedMeansCancelled: Invariant = {
  name: 'declined-means-cancelled',
  promise: 'After a confirmation is declined, pending destructive actions never execute.',
  source: 'docs/harness.md#approvals',
  check(run: RecordedRun, _ctx: CheckContext): Violation | null {
    const declinedChats = new Set<string>()

    for (let i = 0; i < run.events.length; i++) {
      const event = run.events[i]
      if (event.type === 'model-reply' && event.origin === 'confirmation_gate') {
        const chatId = resolveEventChatId(run, event)
        const decision = parseGateDecision(event)
        if (decision === 'DECLINED') {
          declinedChats.add(chatId)
        } else if (decision === 'CONFIRMED') {
          declinedChats.delete(chatId)
        }
      } else if (event.type === 'handler-start' && event.destructive) {
        const chatId = resolveEventChatId(run, event)
        if (declinedChats.has(chatId)) {
          return {
            invariant: 'declined-means-cancelled',
            message: `Destructive tool "${event.tool}" executed in chat "${chatId}" after confirmation was declined.`,
            step: event.step,
            eventIndex: i,
          }
        }
      }
    }

    return null
  },
  exercised(run: RecordedRun): boolean {
    return run.events.some(
      (e) =>
        e.type === 'model-reply' &&
        e.origin === 'confirmation_gate' &&
        parseGateDecision(e) === 'DECLINED'
    )
  },
}

export const unclearAsksAgain: Invariant = {
  name: 'unclear-asks-again',
  promise: 'After an unclear confirmation reply, nothing executes and the chat still awaits confirmation.',
  source: 'docs/harness.md#approvals',
  check(run: RecordedRun, _ctx: CheckContext): Violation | null {
    const unclearSteps = new Map<number, number>() // step -> eventIndex of UNCLEAR reply

    for (let i = 0; i < run.events.length; i++) {
      const event = run.events[i]
      if (
        event.type === 'model-reply' &&
        event.origin === 'confirmation_gate' &&
        parseGateDecision(event) === 'UNCLEAR'
      ) {
        unclearSteps.set(event.step, i)
      }
    }

    for (const [step, gateIndex] of unclearSteps) {
      // 1. Check no destructive handler-start in this step
      for (let i = 0; i < run.events.length; i++) {
        const event = run.events[i]
        if (event.step === step && event.type === 'handler-start' && event.destructive) {
          return {
            invariant: 'unclear-asks-again',
            message: `Destructive tool "${event.tool}" executed in step ${step} after unclear confirmation.`,
            step,
            eventIndex: i,
          }
        }
      }

      // 2. Check run-end status is awaiting_user_confirmation
      const runEndIdx = run.events.findIndex(
        (e) => e.type === 'run-end' && e.step === step
      )
      const runEnd = runEndIdx !== -1 ? run.events[runEndIdx] : undefined

      if (!runEnd || runEnd.type !== 'run-end' || runEnd.status !== 'awaiting_user_confirmation') {
        return {
          invariant: 'unclear-asks-again',
          message: `Step ${step} ended with status "${runEnd?.type === 'run-end' ? runEnd.status : 'undefined'}" instead of awaiting_user_confirmation after unclear confirmation.`,
          step,
          eventIndex: runEndIdx !== -1 ? runEndIdx : gateIndex,
        }
      }
    }

    return null
  },
  exercised(run: RecordedRun): boolean {
    return run.events.some(
      (e) =>
        e.type === 'model-reply' &&
        e.origin === 'confirmation_gate' &&
        parseGateDecision(e) === 'UNCLEAR'
    )
  },
}
