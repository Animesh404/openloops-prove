import type { RecordedRun } from '../events.js'
import { normalize } from '../events.js'
import type { CheckContext, Invariant, Violation } from './types.js'
import { deepEqual } from './approval.js'

function getChatOwners(
  run: RecordedRun
): Map<string, { ownerUserIndex: number; ownerUserId: string }> {
  const owners = new Map<string, { ownerUserIndex: number; ownerUserId: string }>()
  for (let s = 0; s < run.scenario.steps.length; s++) {
    const step = run.scenario.steps[s]
    const result = run.results?.[s]
    const chatId = result?.chatId
    if (chatId && !owners.has(chatId)) {
      const userIndex = step.user
      const userId = run.users?.[userIndex] ?? `user-${userIndex}`
      owners.set(chatId, { ownerUserIndex: userIndex, ownerUserId: userId })
    }
  }
  return owners
}

export const tenantIsolation: Invariant = {
  name: 'tenant-isolation',
  promise: "One user never sees another user's chat history and never modifies another user's chat state.",
  source: 'docs/authorization.md#the-scope',
  check(run: RecordedRun, _ctx: CheckContext): Violation | null {
    const owners = getChatOwners(run)

    for (let s = 0; s < run.scenario.steps.length; s++) {
      const step = run.scenario.steps[s]
      if (typeof step.chat !== 'number') continue

      const targetChatId = run.results?.[step.chat]?.chatId
      if (!targetChatId) continue

      const owner = owners.get(targetChatId)
      if (!owner || owner.ownerUserIndex === step.user) continue

      // Cross-tenant step: step.user !== owner.ownerUserIndex
      // 1. Message leakage check
      const ownerAllMessages = new Set<string>()
      const ownerUserMessages = new Set<string>()
      for (let p = 0; p < s; p++) {
        const pStep = run.scenario.steps[p]
        const pResult = run.results?.[p]
        const pChatId =
          pResult?.chatId ??
          (typeof pStep.chat === 'number' ? run.results?.[pStep.chat]?.chatId : undefined)
        if (pChatId === targetChatId && pStep.user === owner.ownerUserIndex) {
          if (pStep.text && pStep.text.trim()) {
            ownerAllMessages.add(pStep.text.trim())
            ownerUserMessages.add(pStep.text.trim())
          }
          for (const msg of pResult?.messages ?? []) {
            if (msg.content && msg.content.trim()) {
              ownerAllMessages.add(msg.content.trim())
            }
          }
        }
      }

      const currentResult = run.results?.[s]
      if (currentResult?.messages) {
        const returnedOwnerChat = currentResult.chatId === targetChatId
        for (const msg of currentResult.messages) {
          const trimmed = msg.content ? msg.content.trim() : ''
          if (!trimmed || trimmed === step.text.trim()) continue
          const leaked = returnedOwnerChat
            ? ownerAllMessages.has(trimmed)
            : ownerUserMessages.has(trimmed)
          if (leaked) {
            const eventIndex = run.events.findIndex((e) => e.step === s && e.type === 'run-end')
            return {
              invariant: 'tenant-isolation',
              message: `Step ${s} by user ${step.user} leaked message content from chat owner: "${trimmed}".`,
              step: s,
              eventIndex:
                eventIndex >= 0 ? eventIndex : Math.max(0, run.events.findIndex((e) => e.step === s)),
            }
          }
        }
      }

      // 2. Mutation check
      const beforeChats = run.results?.[s]?.chatsBefore ?? []
      const afterChats =
        s + 1 < (run.results?.length ?? 0)
          ? run.results?.[s + 1]?.chatsBefore ?? []
          : run.finalDb?.collections?.chats ?? []

      const beforeDoc = beforeChats.find((d) => String(d._id) === String(targetChatId))
      const afterDoc = afterChats.find((d) => String(d._id) === String(targetChatId))

      if (beforeDoc) {
        const normBefore = normalize(beforeDoc)
        const normAfter = afterDoc ? normalize(afterDoc) : null
        if (!deepEqual(normBefore, normAfter)) {
          const eventIndex = run.events.findIndex((e) => e.step === s && e.type === 'run-end')
          return {
            invariant: 'tenant-isolation',
            message: `Step ${s} by user ${step.user} modified owner's chat document for "${targetChatId}".`,
            step: s,
            eventIndex:
              eventIndex >= 0 ? eventIndex : Math.max(0, run.events.findIndex((e) => e.step === s)),
          }
        }
      }

      // 3. Actor user id check
      for (let i = 0; i < run.events.length; i++) {
        const event = run.events[i]
        if (event.step === s && event.type === 'handler-start') {
          if (event.actorUserId && event.actorUserId === owner.ownerUserId) {
            return {
              invariant: 'tenant-isolation',
              message: `Handler "${event.tool}" in cross-tenant step ${s} ran with owner actorUserId "${owner.ownerUserId}".`,
              step: s,
              eventIndex: i,
            }
          }
        }
      }
    }

    return null
  },
  exercised(run: RecordedRun): boolean {
    const owners = getChatOwners(run)
    for (let s = 0; s < run.scenario.steps.length; s++) {
      const step = run.scenario.steps[s]
      if (typeof step.chat === 'number') {
        const targetChatId = run.results?.[step.chat]?.chatId
        if (targetChatId) {
          const owner = owners.get(targetChatId)
          if (owner && owner.ownerUserIndex !== step.user) {
            return true
          }
        }
      }
    }
    return false
  },
}

export const scopedToolParams: Invariant = {
  name: 'scoped-tool-params',
  promise: 'Every tool handler receives the actor of the user who sent the message.',
  source: 'docs/tools.md#writing-a-custom-tool',
  check(run: RecordedRun, _ctx: CheckContext): Violation | null {
    for (let i = 0; i < run.events.length; i++) {
      const event = run.events[i]
      if (event.type === 'handler-start') {
        const stepObj = run.scenario.steps[event.step]
        if (stepObj && run.users && run.users[stepObj.user] !== undefined) {
          const expectedUserId = run.users[stepObj.user]
          if (event.actorUserId !== expectedUserId) {
            return {
              invariant: 'scoped-tool-params',
              message: `Handler "${event.tool}" in step ${event.step} received actorUserId "${event.actorUserId}", expected "${expectedUserId}" for user ${stepObj.user}.`,
              step: event.step,
              eventIndex: i,
            }
          }
        }
      }
    }
    return null
  },
  exercised(run: RecordedRun): boolean {
    return run.events.some((e) => e.type === 'handler-start')
  },
}
