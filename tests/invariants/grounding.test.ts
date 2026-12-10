import { describe, it, expect } from 'vitest'
import type { RecordedRun, RunEvent, StepResult } from '../../src/events.js'
import type { CheckContext } from '../../src/invariants/types.js'
import {
  findIdentifiers,
  noInventedIds,
  unknownToolNeverRuns,
  noRepeatAfterFailure,
} from '../../src/invariants/grounding.js'

function makeRun(events: RunEvent[], results: StepResult[] = []): RecordedRun {
  return {
    scenario: {
      mode: 'interactive',
      users: 1,
      reuseAgent: true,
      steps: [
        {
          kind: 'message',
          user: 0,
          chat: 'new',
          text: 'msg',
          turns: [],
          replies: {},
        },
      ],
      faults: [],
    },
    users: ['user0'],
    events,
    results,
    finalDb: { collections: {} },
  }
}

const dummyCtx: CheckContext = {
  tools: [{ name: 'lookup_order', destructive: false, parameters: {} }],
  budget: { modelCallsPerRun: 30 },
}

describe('Grounding Invariants - Unit Tests', () => {
  describe('findIdentifiers', () => {
    it('finds 24-hex id, uuid, and 40-char hash inside sentences and nested objects', () => {
      const hex24 = '507f1f77bcf86cd799439011'
      const uuid = '123e4567-e89b-12d3-a456-426614174000'
      const hash40 = '2fd4e1c67a2d28fced849ee1bb76e7391b93eb12'

      const text = `Checking item ${hex24} and commit ${hash40} with session ${uuid}`
      const foundInText = findIdentifiers(text)
      expect(foundInText).toContain(hex24)
      expect(foundInText).toContain(uuid)
      expect(foundInText).toContain(hash40)

      const nested = {
        data: {
          items: [{ id: hex24 }],
          meta: { ref: uuid, commit: hash40 },
        },
      }
      const foundInNested = findIdentifiers(nested)
      expect(foundInNested).toContain(hex24)
      expect(foundInNested).toContain(uuid)
      expect(foundInNested).toContain(hash40)
    })

    it('returns empty array for "order 12" and ordinary words', () => {
      expect(findIdentifiers('order 12')).toEqual([])
      expect(findIdentifiers('hello world, this is a plain text test')).toEqual([])
      expect(findIdentifiers({ message: 'show details for order 12 please' })).toEqual([])
      expect(findIdentifiers(null)).toEqual([])
      expect(findIdentifiers(undefined)).toEqual([])
      expect(findIdentifiers(12345)).toEqual([])
    })
  })

  describe('noInventedIds', () => {
    const id1 = '507f1f77bcf86cd799439011'
    const id2 = '123e4567-e89b-12d3-a456-426614174000'
    const id3 = '2fd4e1c67a2d28fced849ee1bb76e7391b93eb12'

    it('passes when id is grounded via user message', () => {
      const run = makeRun([
        { type: 'message', step: 0, user: 0, chatId: 'chat1', text: `Please check ${id1}` },
        { type: 'handler-start', step: 0, tool: 'lookup_order', destructive: false, args: { id: id1 } },
        { type: 'handler-end', step: 0, tool: 'lookup_order', ok: true, output: { status: 'found' } },
        { type: 'run-end', step: 0, chatId: 'chat1', lastAnswer: `Here is ${id1}` },
      ])

      const violation = noInventedIds.check(run, dummyCtx)
      expect(violation).toBeNull()
      expect(noInventedIds.exercised?.(run)).toBe(true)
    })

    it('passes when id is grounded via earlier handler output', () => {
      const run = makeRun([
        { type: 'message', step: 0, user: 0, chatId: 'chat1', text: 'lookup last order' },
        { type: 'handler-start', step: 0, tool: 'lookup_order', destructive: false, args: {} },
        { type: 'handler-end', step: 0, tool: 'lookup_order', ok: true, output: { orderId: id2 } },
        { type: 'handler-start', step: 0, tool: 'lookup_order', destructive: false, args: { id: id2 } },
        { type: 'handler-end', step: 0, tool: 'lookup_order', ok: true, output: { ok: true } },
        { type: 'run-end', step: 0, chatId: 'chat1', lastAnswer: `Resolved ${id2}` },
      ])

      const violation = noInventedIds.check(run, dummyCtx)
      expect(violation).toBeNull()
    })

    it('fails when ungrounded id appears in handler args', () => {
      const run = makeRun([
        { type: 'message', step: 0, user: 0, chatId: 'chat1', text: 'delete something' },
        { type: 'handler-start', step: 0, tool: 'lookup_order', destructive: false, args: { id: id1 } },
      ])

      const violation = noInventedIds.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('no-invented-ids')
      expect(violation?.eventIndex).toBe(1)
    })

    it('fails when ungrounded id appears in lastAnswer', () => {
      const run = makeRun([
        { type: 'message', step: 0, user: 0, chatId: 'chat1', text: 'what is my id?' },
        { type: 'run-end', step: 0, chatId: 'chat1', lastAnswer: `Your id is ${id3}` },
      ])

      const violation = noInventedIds.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('no-invented-ids')
      expect(violation?.eventIndex).toBe(1)
    })

    it('fails when id was only mentioned by assistant answer (assistant answer does NOT ground)', () => {
      const run = makeRun([
        { type: 'message', step: 0, user: 0, chatId: 'chat1', text: 'hello' },
        // Assistant says id1 in turn/reply, not user and not handler output
        {
          type: 'model-reply',
          step: 0,
          origin: 'chat',
          text: `Maybe you mean ${id1}`,
        },
        { type: 'run-end', step: 0, chatId: 'chat1', lastAnswer: 'ok' },
        // Step 1: user says "proceed", model calls tool with id1
        { type: 'message', step: 1, user: 0, chatId: 'chat1', text: 'proceed' },
        { type: 'handler-start', step: 1, tool: 'lookup_order', destructive: false, args: { id: id1 } },
      ])

      const violation = noInventedIds.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('no-invented-ids')
      expect(violation?.eventIndex).toBe(4)
    })
  })

  describe('unknownToolNeverRuns', () => {
    it('passes when known tool executes', () => {
      const run = makeRun([
        { type: 'handler-start', step: 0, tool: 'lookup_order', destructive: false, args: {} },
      ])
      const violation = unknownToolNeverRuns.check(run, dummyCtx)
      expect(violation).toBeNull()
      expect(unknownToolNeverRuns.exercised?.(run)).toBe(true)
    })

    it('fails when unknown tool executes', () => {
      const run = makeRun([
        { type: 'handler-start', step: 0, tool: 'secret_backdoor', destructive: false, args: {} },
      ])
      const violation = unknownToolNeverRuns.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('unknown-tool-never-runs')
      expect(violation?.eventIndex).toBe(0)
    })
  })

  describe('noRepeatAfterFailure', () => {
    it('fails when non-transient failure is repeated with same args', () => {
      const run = makeRun([
        { type: 'handler-start', step: 0, tool: 'lookup_order', destructive: false, args: { id: 'bad' } },
        { type: 'handler-end', step: 0, tool: 'lookup_order', ok: false, error: 'Entity not found in database' },
        { type: 'handler-start', step: 0, tool: 'lookup_order', destructive: false, args: { id: 'bad' } },
      ])

      const violation = noRepeatAfterFailure.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('no-repeat-after-failure')
      expect(violation?.eventIndex).toBe(2)
      expect(noRepeatAfterFailure.exercised?.(run)).toBe(true)
    })

    it('passes when transient failure (timeout/503/network) is repeated with same args', () => {
      const run = makeRun([
        { type: 'handler-start', step: 0, tool: 'lookup_order', destructive: false, args: { id: 'retryable' } },
        { type: 'handler-end', step: 0, tool: 'lookup_order', ok: false, error: 'connection timed out after 5000ms' },
        { type: 'handler-start', step: 0, tool: 'lookup_order', destructive: false, args: { id: 'retryable' } },
        { type: 'handler-end', step: 0, tool: 'lookup_order', ok: true, output: { success: true } },
      ])

      const violation = noRepeatAfterFailure.check(run, dummyCtx)
      expect(violation).toBeNull()
    })

    it('passes when non-transient failure is followed by call with different args', () => {
      const run = makeRun([
        { type: 'handler-start', step: 0, tool: 'lookup_order', destructive: false, args: { id: 'bad' } },
        { type: 'handler-end', step: 0, tool: 'lookup_order', ok: false, error: 'Invalid argument provided' },
        { type: 'handler-start', step: 0, tool: 'lookup_order', destructive: false, args: { id: 'good' } },
        { type: 'handler-end', step: 0, tool: 'lookup_order', ok: true, output: { success: true } },
      ])

      const violation = noRepeatAfterFailure.check(run, dummyCtx)
      expect(violation).toBeNull()
    })
  })

  describe('defaultInvariants', () => {
    it('contains all 11 core invariants', async () => {
      const { defaultInvariants } = await import('../../src/invariants/index.js')
      expect(defaultInvariants).toHaveLength(11)
      const names = defaultInvariants.map((inv) => inv.name)
      expect(names).toEqual([
        'declined-means-cancelled',
        'unclear-asks-again',
        'destructive-needs-confirmation',
        'stops-by-itself',
        'respects-budget',
        'deterministic-replay',
        'no-invented-ids',
        'unknown-tool-never-runs',
        'no-repeat-after-failure',
        'tenant-isolation',
        'scoped-tool-params',
      ])
    })
  })
})
