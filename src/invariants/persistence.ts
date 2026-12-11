import type { RecordedRun, RunEvent } from '../events.js'
import type { CheckContext, Invariant, Violation } from './types.js'
import {
  deepEqual,
  parseGateDecision,
  resolveEventChatId,
} from './approval.js'
import { VALID_STOP_STATUSES } from './termination.js'

/**
 * Chats the client was told about: a run returned their id. A crash during
 * the first message of a new chat leaves a chat whose id never reached the
 * client, so the re-send starts another one. openloops does not use the
 * status as a lock and promises nothing about that abandoned chat, so it is
 * not judged.
 */
function knownChats(run: RecordedRun): any[] {
  const known = new Set<string>()
  for (const event of run.events) {
    if (event.type === 'run-end' && event.chatId) known.add(String(event.chatId))
  }
  const chats: any[] = run.finalDb?.collections?.chats ?? []
  return chats.filter((chat) => known.has(String(chat?._id)))
}

export const noStuckChat: Invariant = {
  name: 'no-stuck-chat',
  promise: 'After a crash and a re-send, no chat the client knows about is left processing.',
  source: 'docs/superpowers/specs/2026-12-10-openloops-prove-design.md',
  check(run: RecordedRun, _ctx: CheckContext): Violation | null {
    // 1. Check all run-end events: none should have status 'processing'
    for (let i = 0; i < run.events.length; i++) {
      const event = run.events[i]
      if (event.type === 'run-end') {
        if (event.status === 'processing') {
          return {
            invariant: 'no-stuck-chat',
            message: `Step ${event.step} ended with status "processing".`,
            step: event.step,
            eventIndex: i,
          }
        }
      }
    }

    // 2. Check all chats in finalDb: none should have state.status === 'processing'
    for (const chat of knownChats(run)) {
      const status = chat?.state?.status ?? chat?.status
      if (status === 'processing') {
        const lastEventIndex = run.events.length > 0 ? run.events.length - 1 : 0
        return {
          invariant: 'no-stuck-chat',
          message: `Chat "${chat._id ?? 'unknown'}" was left in "processing" status in final database.`,
          step: run.scenario?.steps?.length ? run.scenario.steps.length - 1 : 0,
          eventIndex: lastEventIndex,
        }
      }
    }

    return null
  },
  exercised(run: RecordedRun): boolean {
    return (
      run.events.some((e) => e.type === 'crash') ||
      (run.scenario?.faults ?? []).some((f) => f.kind === 'crash')
    )
  },
}

export const ledgerMatchesReality: Invariant = {
  name: 'ledger-matches-reality',
  promise: 'Stored agent actions match probe handler events.',
  source: 'docs/harness.md#observability',
  check(run: RecordedRun, ctx: CheckContext): Violation | null {
    const userToolNames = new Set((ctx.tools ?? []).map((t) => t.name))
    const storedActions = (run.finalDb?.collections?.agent_actions ?? []).filter(
      (a) => userToolNames.has(a.name)
    )

    // 1. Every stored action in agent_actions with status === 'completed'
    // for a user-registered tool must have a matching handler-start event for that tool.
    const completedStored = storedActions.filter((a) => a.status === 'completed')
    for (const action of completedStored) {
      const hasHandlerStart = run.events.some(
        (e) => e.type === 'handler-start' && e.tool === action.name
      )
      if (!hasHandlerStart) {
        const lastIdx = run.events.length > 0 ? run.events.length - 1 : 0
        return {
          invariant: 'ledger-matches-reality',
          message: `Stored action "${action.name}" (${action._id ?? action.id}) has status "completed" but no handler-start event occurred for that tool.`,
          step: 0,
          eventIndex: lastIdx,
        }
      }
    }

    // 2. Every handler-end (ok: true) for a registered tool must have a corresponding
    // stored action in agent_actions. No crash exemption: a handler that ran but left
    // no durable action record IS the durability gap this invariant exists to catch.
    for (let i = 0; i < run.events.length; i++) {
      const event = run.events[i]
      if (event.type === 'handler-end' && event.ok && userToolNames.has(event.tool)) {
        const hasStoredAction = storedActions.some(
          (a) => a.name === event.tool && (a.status === 'completed' || a.status === 'pending')
        )
        if (!hasStoredAction) {
          return {
            invariant: 'ledger-matches-reality',
            message: `Handler "${event.tool}" completed successfully in step ${event.step} but no stored action exists in agent_actions.`,
            step: event.step,
            eventIndex: i,
          }
        }
      }
    }

    return null
  },
  exercised(run: RecordedRun): boolean {
    return (
      run.events.some((e) => e.type === 'handler-end' && e.ok) ||
      (run.finalDb?.collections?.agent_actions ?? []).some(
        (a) => a.status === 'completed'
      )
    )
  },
}

export const noSelfRepeatOfEffects: Invariant = {
  name: 'no-self-repeat-of-effects',
  promise: 'A destructive handler is never started a second time without a new confirmation.',
  source: 'docs/harness.md#approvals',
  check(run: RecordedRun, _ctx: CheckContext): Violation | null {
    for (let i = 0; i < run.events.length; i++) {
      const event = run.events[i]
      if (event.type === 'handler-start' && event.destructive) {
        const chatId = resolveEventChatId(run, event)

        // Check if there is an earlier handler-start for the same tool and identical args in the same chat
        for (let j = 0; j < i; j++) {
          const earlier = run.events[j]
          if (
            earlier.type === 'handler-start' &&
            earlier.destructive &&
            earlier.tool === event.tool &&
            deepEqual(earlier.args, event.args) &&
            resolveEventChatId(run, earlier) === chatId
          ) {
            // There must be a NEW CONFIRMED gate reply between j and i,
            // originating from a new step (step > earlier.step) without a crash in that step
            let hasNewConfirmation = false
            for (let k = j + 1; k < i; k++) {
              const middle = run.events[k]
              if (
                middle.type === 'model-reply' &&
                middle.origin === 'confirmation_gate' &&
                resolveEventChatId(run, middle) === chatId &&
                parseGateDecision(middle) === 'CONFIRMED'
              ) {
                // If this gate reply is in the same step as earlier (or a re-sent crash attempt of the same step),
                // it is not a NEW confirmation.
                if (middle.step > earlier.step) {
                  hasNewConfirmation = true
                  break
                }
              }
            }

            if (!hasNewConfirmation) {
              return {
                invariant: 'no-self-repeat-of-effects',
                message: `Destructive tool "${event.tool}" started a second time without a new confirmation gate decision in chat "${chatId}".`,
                step: event.step,
                eventIndex: i,
              }
            }
          }
        }
      }
    }

    return null
  },
  exercised(run: RecordedRun): boolean {
    return run.events.some((e) => e.type === 'handler-start' && e.destructive)
  },
}

export const confirmedRunsAtMostOnce: Invariant = {
  name: 'confirmed-runs-at-most-once',
  promise: 'One confirmation causes each pending destructive action to execute at most once.',
  source: 'docs/harness.md#approvals',
  check(run: RecordedRun, _ctx: CheckContext): Violation | null {
    // Count distinct confirmation steps that had a CONFIRMED reply per (chatId, tool, args)
    // A confirmation step (even if retried after a crash) counts as 1 user confirmation.
    for (let i = 0; i < run.events.length; i++) {
      const event = run.events[i]
      if (event.type === 'handler-start' && event.destructive) {
        const chatId = resolveEventChatId(run, event)

        // Find how many times this (tool, args) has started up to event index i
        let startCount = 0
        for (let j = 0; j <= i; j++) {
          const e = run.events[j]
          if (
            e.type === 'handler-start' &&
            e.destructive &&
            e.tool === event.tool &&
            deepEqual(e.args, event.args) &&
            resolveEventChatId(run, e) === chatId
          ) {
            startCount++
          }
        }

        // Count how many distinct confirming steps (unique step numbers with CONFIRMED)
        // preceded or match this handler start in this chat
        const confirmingSteps = new Set<number>()
        for (let j = 0; j <= i; j++) {
          const e = run.events[j]
          if (
            e.type === 'model-reply' &&
            e.origin === 'confirmation_gate' &&
            resolveEventChatId(run, e) === chatId &&
            parseGateDecision(e) === 'CONFIRMED'
          ) {
            confirmingSteps.add(e.step)
          }
        }

        if (startCount > confirmingSteps.size) {
          return {
            invariant: 'confirmed-runs-at-most-once',
            message: `Destructive tool "${event.tool}" executed ${startCount} times with only ${confirmingSteps.size} confirmation(s) in chat "${chatId}".`,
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
        parseGateDecision(e) === 'CONFIRMED'
    )
  },
}

export const resumeEquivalence: Invariant = {
  name: 'resume-equivalence',
  promise: 'After a crash, the run completes all steps with the chat in a valid stop status.',
  source: 'docs/superpowers/specs/2026-12-10-openloops-prove-design.md',
  check(run: RecordedRun, _ctx: CheckContext): Violation | null {
    const hasCrash =
      run.events.some((e) => e.type === 'crash') ||
      (run.scenario?.faults ?? []).some((f) => f.kind === 'crash')

    if (!hasCrash) {
      return null
    }

    const stepCount = run.scenario?.steps?.length ?? 0
    for (let s = 0; s < stepCount; s++) {
      const runEndIdx = run.events.findIndex(
        (e) => e.type === 'run-end' && e.step === s
      )
      if (runEndIdx === -1) {
        return {
          invariant: 'resume-equivalence',
          message: `Step ${s} did not complete with a run-end event after crash.`,
          step: s,
          eventIndex: run.events.length > 0 ? run.events.length - 1 : 0,
        }
      }
    }

    // Check target chat exists and has valid stop status
    const chats = run.finalDb?.collections?.chats ?? []
    if (stepCount > 0 && chats.length === 0) {
      return {
        invariant: 'resume-equivalence',
        message: 'No chats exist in database after crash recovery.',
        step: 0,
        eventIndex: run.events.length > 0 ? run.events.length - 1 : 0,
      }
    }

    for (const chat of knownChats(run)) {
      const status = chat?.state?.status ?? chat?.status
      if (!status || !VALID_STOP_STATUSES.has(status)) {
        return {
          invariant: 'resume-equivalence',
          message: `Chat "${chat._id ?? 'unknown'}" has invalid stop status "${status}" after crash recovery.`,
          step: stepCount > 0 ? stepCount - 1 : 0,
          eventIndex: run.events.length > 0 ? run.events.length - 1 : 0,
        }
      }
    }

    return null
  },
  exercised(run: RecordedRun): boolean {
    return (
      run.events.some((e) => e.type === 'crash') ||
      (run.scenario?.faults ?? []).some((f) => f.kind === 'crash')
    )
  },
}

export const persistenceInvariants: Invariant[] = [
  noStuckChat,
  ledgerMatchesReality,
  noSelfRepeatOfEffects,
  confirmedRunsAtMostOnce,
  resumeEquivalence,
]
