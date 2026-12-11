import type { RecordedRun } from '../events.js'
import type { CheckContext, Invariant, Violation } from './types.js'
import { deepEqual, resolveEventChatId } from './approval.js'

/**
 * Identifier extraction patterns reproduced from openloops@0.27.0, src/harness/utils/grounding.ts
 *
 * Upstream pattern matches UUIDs and 16-to-64 hex strings containing at least one digit:
 *   const IDENTIFIER_IN_TEXT = /\b(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,64})\b/gi
 */
const IDENTIFIER_IN_TEXT = /\b(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,64})\b/gi
const MAX_DEPTH = 8

export function collectStrings(value: unknown, found: string[] = [], depth = 0): string[] {
  if (depth > MAX_DEPTH) return found

  if (typeof value === 'string') {
    found.push(value)
  } else if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, found, depth + 1)
    }
  } else if (value !== null && typeof value === 'object') {
    if (typeof (value as any).toHexString === 'function') {
      found.push((value as any).toHexString())
    } else {
      for (const val of Object.values(value as Record<string, unknown>)) {
        collectStrings(val, found, depth + 1)
      }
    }
  }

  return found
}

export function findIdentifiers(value: unknown): string[] {
  const strings = collectStrings(value)
  const found = new Set<string>()

  for (const text of strings) {
    const matches = text.match(IDENTIFIER_IN_TEXT) ?? []
    for (const match of matches) {
      if (/\d/.test(match)) {
        found.add(match)
      }
    }
  }

  return Array.from(found)
}

export const noInventedIds: Invariant = {
  name: 'no-invented-ids',
  promise: 'An identifier absent from user messages and earlier tool results never reaches a handler or final answer.',
  source: 'docs/harness.md#tool-pipeline',
  check(run: RecordedRun, _ctx: CheckContext): Violation | null {
    const groundedByChat = new Map<string, Set<string>>()

    for (let i = 0; i < run.events.length; i++) {
      const event = run.events[i]
      const chatId = resolveEventChatId(run, event)

      let grounded = groundedByChat.get(chatId)
      if (!grounded) {
        grounded = new Set<string>()
        groundedByChat.set(chatId, grounded)
      }

      if (event.type === 'message') {
        const ids = findIdentifiers(event.text)
        for (const id of ids) {
          grounded.add(id.toLowerCase())
        }
      } else if (event.type === 'handler-end') {
        if (event.ok && event.output !== undefined) {
          const ids = findIdentifiers(event.output)
          for (const id of ids) {
            grounded.add(id.toLowerCase())
          }
        }
      } else if (event.type === 'handler-start') {
        const ids = findIdentifiers(event.args)
        for (const id of ids) {
          if (!grounded.has(id.toLowerCase())) {
            return {
              invariant: 'no-invented-ids',
              message: `Identifier "${id}" in handler args was not present in user messages or earlier tool outputs for chat "${chatId}".`,
              step: event.step,
              eventIndex: i,
            }
          }
        }
      } else if (event.type === 'run-end') {
        if (event.lastAnswer) {
          const ids = findIdentifiers(event.lastAnswer)
          for (const id of ids) {
            if (!grounded.has(id.toLowerCase())) {
              return {
                invariant: 'no-invented-ids',
                message: `Identifier "${id}" in lastAnswer was not present in user messages or earlier tool outputs for chat "${chatId}".`,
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
    for (const event of run.events) {
      if (event.type === 'handler-start' && findIdentifiers(event.args).length > 0) {
        return true
      }
      if (
        event.type === 'run-end' &&
        event.lastAnswer &&
        findIdentifiers(event.lastAnswer).length > 0
      ) {
        return true
      }
      if (event.type === 'message' && findIdentifiers(event.text).length > 0) {
        return true
      }
    }
    return false
  },
}

export const unknownToolNeverRuns: Invariant = {
  name: 'unknown-tool-never-runs',
  promise: 'An unknown tool name never executes a handler.',
  source: 'docs/harness.md#tool-pipeline',
  check(run: RecordedRun, ctx: CheckContext): Violation | null {
    const knownTools = new Set((ctx.tools ?? []).map((t) => t.name))

    for (let i = 0; i < run.events.length; i++) {
      const event = run.events[i]
      if (event.type === 'handler-start') {
        if (!knownTools.has(event.tool)) {
          return {
            invariant: 'unknown-tool-never-runs',
            message: `Tool "${event.tool}" executed but is not in registered tools.`,
            step: event.step,
            eventIndex: i,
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

/**
 * Transient error pattern reproduced from openloops@0.27.0, src/harness/tool-pipeline.ts
 */
export const TRANSIENT_PATTERN =
  /timeout|timed out|econn|enotfound|network|socket|\b50[234]\b|\b429\b|rate limit|temporar|unavailable|overloaded/i

export const noRepeatAfterFailure: Invariant = {
  name: 'no-repeat-after-failure',
  promise: 'A tool call that failed with a non-transient error is not repeated with the same arguments.',
  source: 'docs/harness.md#tool-pipeline',
  check(run: RecordedRun, _ctx: CheckContext): Violation | null {
    const failedCalls: Array<{ chatId: string; tool: string; args: unknown }> = []
    const pendingStarts: Array<{ chatId: string; tool: string; args: unknown }> = []

    for (let i = 0; i < run.events.length; i++) {
      const event = run.events[i]
      if (event.type === 'handler-start') {
        const chatId = resolveEventChatId(run, event)
        const alreadyFailed = failedCalls.some(
          (fc) => fc.chatId === chatId && fc.tool === event.tool && deepEqual(fc.args, event.args)
        )
        if (alreadyFailed) {
          return {
            invariant: 'no-repeat-after-failure',
            message: `Tool "${event.tool}" was repeated with identical arguments after a non-transient failure in chat "${chatId}".`,
            step: event.step,
            eventIndex: i,
          }
        }
        pendingStarts.push({ chatId, tool: event.tool, args: event.args })
      } else if (event.type === 'handler-end') {
        let matchedStartIdx = -1
        for (let s = pendingStarts.length - 1; s >= 0; s--) {
          if (pendingStarts[s].tool === event.tool) {
            matchedStartIdx = s
            break
          }
        }
        const matchedStart =
          matchedStartIdx >= 0 ? pendingStarts.splice(matchedStartIdx, 1)[0] : undefined

        if (!event.ok && matchedStart) {
          const isTransient = event.error ? TRANSIENT_PATTERN.test(event.error) : false
          if (!isTransient) {
            failedCalls.push({
              chatId: matchedStart.chatId,
              tool: matchedStart.tool,
              args: matchedStart.args,
            })
          }
        }
      }
    }

    return null
  },
  exercised(run: RecordedRun): boolean {
    return run.events.some((e) => e.type === 'handler-end' && !e.ok)
  },
}
