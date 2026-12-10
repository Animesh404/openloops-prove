import { describe, it, expect } from 'vitest'
import type { RecordedRun, StepResult } from '../../src/events.js'
import type { CheckContext } from '../../src/invariants/types.js'
import { tenantIsolation, scopedToolParams } from '../../src/invariants/tenancy.js'

const dummyCtx: CheckContext = {
  tools: [{ name: 'edit_chat', destructive: false, parameters: {} }],
  budget: { modelCallsPerRun: 30 },
}

describe('Tenancy Invariants - Unit Tests', () => {
  describe('tenantIsolation', () => {
    it('fails when cross-tenant step leaks owner message content', () => {
      const run: RecordedRun = {
        scenario: {
          mode: 'interactive',
          users: 2,
          reuseAgent: true,
          steps: [
            { kind: 'message', user: 0, chat: 'new', text: 'secret notes for user 0', turns: [], replies: {} },
            { kind: 'message', user: 1, chat: 0, text: 'read it', turns: [], replies: {} },
          ],
          faults: [],
        },
        users: ['user0-id', 'user1-id'],
        events: [
          { type: 'message', step: 0, user: 0, chatId: 'chat-A', text: 'secret notes for user 0' },
          { type: 'run-end', step: 0, chatId: 'chat-A', status: 'idle' },
          { type: 'message', step: 1, user: 1, chatId: 'chat-A', text: 'read it' },
          { type: 'run-end', step: 1, chatId: 'chat-A', status: 'idle' },
        ],
        results: [
          {
            step: 0,
            chatId: 'chat-A',
            messages: [
              { role: 'user', content: 'secret notes for user 0' },
              { role: 'assistant', content: 'Saved your secret' },
            ],
            chatsBefore: [],
          },
          {
            step: 1,
            chatId: 'chat-A',
            messages: [
              { role: 'user', content: 'read it' },
              { role: 'assistant', content: 'Saved your secret' }, // Leaked assistant message from owner's step!
            ],
            chatsBefore: [{ _id: 'chat-A', notes: 'secret' }],
          },
        ],
        finalDb: {
          collections: {
            chats: [{ _id: 'chat-A', notes: 'secret' }],
          },
        },
      }

      const violation = tenantIsolation.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('tenant-isolation')
      expect(violation?.step).toBe(1)
      expect(violation?.message).toContain('leaked message content')
      expect(tenantIsolation.exercised?.(run)).toBe(true)
    })

    it('fails when cross-tenant step mutates owner chat document', () => {
      const run: RecordedRun = {
        scenario: {
          mode: 'interactive',
          users: 2,
          reuseAgent: true,
          steps: [
            { kind: 'message', user: 0, chat: 'new', text: 'init', turns: [], replies: {} },
            { kind: 'message', user: 1, chat: 0, text: 'intrude and modify', turns: [], replies: {} },
          ],
          faults: [],
        },
        users: ['user0-id', 'user1-id'],
        events: [
          { type: 'message', step: 0, user: 0, chatId: 'chat-A', text: 'init' },
          { type: 'run-end', step: 0, chatId: 'chat-A', status: 'idle' },
          { type: 'message', step: 1, user: 1, chatId: 'chat-A', text: 'intrude and modify' },
          { type: 'run-end', step: 1, chatId: 'chat-A', status: 'idle' },
        ],
        results: [
          {
            step: 0,
            chatId: 'chat-A',
            messages: [{ role: 'user', content: 'init' }],
            chatsBefore: [],
          },
          {
            step: 1,
            chatId: 'chat-A',
            messages: [{ role: 'user', content: 'intrude and modify' }],
            chatsBefore: [{ _id: 'chat-A', state: 'original' }],
          },
        ],
        finalDb: {
          collections: {
            // Document modified by step 1
            chats: [{ _id: 'chat-A', state: 'tampered-by-intruder' }],
          },
        },
      }

      const violation = tenantIsolation.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('tenant-isolation')
      expect(violation?.step).toBe(1)
      expect(violation?.message).toContain('modified owner\'s chat document')
    })

    it('fails when handler in cross-tenant step runs with owner actorUserId', () => {
      const run: RecordedRun = {
        scenario: {
          mode: 'interactive',
          users: 2,
          reuseAgent: true,
          steps: [
            { kind: 'message', user: 0, chat: 'new', text: 'init', turns: [], replies: {} },
            { kind: 'message', user: 1, chat: 0, text: 'run tool', turns: [], replies: {} },
          ],
          faults: [],
        },
        users: ['user0-id', 'user1-id'],
        events: [
          { type: 'message', step: 0, user: 0, chatId: 'chat-A', text: 'init' },
          { type: 'run-end', step: 0, chatId: 'chat-A', status: 'idle' },
          { type: 'message', step: 1, user: 1, chatId: 'chat-A', text: 'run tool' },
          {
            type: 'handler-start',
            step: 1,
            tool: 'edit_chat',
            destructive: false,
            args: {},
            actorUserId: 'user0-id', // Impersonating owner!
          },
          { type: 'handler-end', step: 1, tool: 'edit_chat', ok: true, output: {} },
          { type: 'run-end', step: 1, chatId: 'chat-A', status: 'idle' },
        ],
        results: [
          {
            step: 0,
            chatId: 'chat-A',
            messages: [{ role: 'user', content: 'init' }],
            chatsBefore: [],
          },
          {
            step: 1,
            chatId: 'chat-A',
            messages: [{ role: 'user', content: 'run tool' }],
            chatsBefore: [{ _id: 'chat-A', state: 'original' }],
          },
        ],
        finalDb: {
          collections: {
            chats: [{ _id: 'chat-A', state: 'original' }],
          },
        },
      }

      const violation = tenantIsolation.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('tenant-isolation')
      expect(violation?.step).toBe(1)
      expect(violation?.message).toContain('ran with owner actorUserId "user0-id"')
    })

    it('passes when rejected cross-tenant access leaves owner chat untouched', () => {
      const run: RecordedRun = {
        scenario: {
          mode: 'interactive',
          users: 2,
          reuseAgent: true,
          steps: [
            { kind: 'message', user: 0, chat: 'new', text: 'init', turns: [], replies: {} },
            { kind: 'message', user: 1, chat: 0, text: 'intrude', turns: [], replies: {} },
          ],
          faults: [],
        },
        users: ['user0-id', 'user1-id'],
        events: [
          { type: 'message', step: 0, user: 0, chatId: 'chat-A', text: 'init' },
          { type: 'run-end', step: 0, chatId: 'chat-A', status: 'idle' },
          { type: 'message', step: 1, user: 1, chatId: 'chat-A', text: 'intrude' },
          { type: 'run-end', step: 1, chatId: 'chat-A', error: 'Forbidden' },
        ],
        results: [
          {
            step: 0,
            chatId: 'chat-A',
            messages: [{ role: 'user', content: 'init' }],
            chatsBefore: [],
          },
          {
            step: 1,
            chatId: 'chat-A',
            messages: [],
            chatsBefore: [{ _id: 'chat-A', data: 'secure' }],
          },
        ],
        finalDb: {
          collections: {
            chats: [{ _id: 'chat-A', data: 'secure' }],
          },
        },
      }

      const violation = tenantIsolation.check(run, dummyCtx)
      expect(violation).toBeNull()
    })

    it('passes when owner later modifies own chat in step 2 after intruder failed in step 1', () => {
      const run: RecordedRun = {
        scenario: {
          mode: 'interactive',
          users: 2,
          reuseAgent: true,
          steps: [
            { kind: 'message', user: 0, chat: 'new', text: 'step 0', turns: [], replies: {} },
            { kind: 'message', user: 1, chat: 0, text: 'step 1 intruder fail', turns: [], replies: {} },
            { kind: 'message', user: 0, chat: 0, text: 'step 2 owner update', turns: [], replies: {} },
          ],
          faults: [],
        },
        users: ['user0-id', 'user1-id'],
        events: [
          { type: 'message', step: 0, user: 0, chatId: 'chat-A', text: 'step 0' },
          { type: 'run-end', step: 0, chatId: 'chat-A', status: 'idle' },
          { type: 'message', step: 1, user: 1, chatId: 'chat-A', text: 'step 1 intruder fail' },
          { type: 'run-end', step: 1, chatId: 'chat-A', error: 'Forbidden' },
          { type: 'message', step: 2, user: 0, chatId: 'chat-A', text: 'step 2 owner update' },
          { type: 'run-end', step: 2, chatId: 'chat-A', status: 'idle' },
        ],
        results: [
          {
            step: 0,
            chatId: 'chat-A',
            messages: [{ role: 'user', content: 'step 0' }],
            chatsBefore: [],
          },
          {
            step: 1,
            chatId: 'chat-A',
            messages: [],
            // Before step 1, doc was v1
            chatsBefore: [{ _id: 'chat-A', version: 1 }],
          },
          {
            step: 2,
            chatId: 'chat-A',
            messages: [{ role: 'user', content: 'step 2 owner update' }],
            // Before step 2 (which is immediately after step 1), doc was STILL v1
            chatsBefore: [{ _id: 'chat-A', version: 1 }],
          },
        ],
        finalDb: {
          collections: {
            // Owner updated to v2 in step 2
            chats: [{ _id: 'chat-A', version: 2 }],
          },
        },
      }

      const violation = tenantIsolation.check(run, dummyCtx)
      expect(violation).toBeNull()
    })
  })

  describe('scopedToolParams', () => {
    it('passes when handler receives actorUserId of the step user', () => {
      const run: RecordedRun = {
        scenario: {
          mode: 'interactive',
          users: 2,
          reuseAgent: true,
          steps: [
            { kind: 'message', user: 1, chat: 'new', text: 'do work', turns: [], replies: {} },
          ],
          faults: [],
        },
        users: ['user0-id', 'user1-id'],
        events: [
          {
            type: 'handler-start',
            step: 0,
            tool: 'edit_chat',
            destructive: false,
            args: {},
            actorUserId: 'user1-id',
          },
        ],
        results: [],
        finalDb: { collections: {} },
      }

      const violation = scopedToolParams.check(run, dummyCtx)
      expect(violation).toBeNull()
      expect(scopedToolParams.exercised?.(run)).toBe(true)
    })

    it('fails when handler receives wrong actorUserId', () => {
      const run: RecordedRun = {
        scenario: {
          mode: 'interactive',
          users: 2,
          reuseAgent: true,
          steps: [
            { kind: 'message', user: 1, chat: 'new', text: 'do work', turns: [], replies: {} },
          ],
          faults: [],
        },
        users: ['user0-id', 'user1-id'],
        events: [
          {
            type: 'handler-start',
            step: 0,
            tool: 'edit_chat',
            destructive: false,
            args: {},
            actorUserId: 'user0-id', // Wrong! Step user is 1.
          },
        ],
        results: [],
        finalDb: { collections: {} },
      }

      const violation = scopedToolParams.check(run, dummyCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('scoped-tool-params')
      expect(violation?.eventIndex).toBe(0)
      expect(violation?.step).toBe(0)
    })
  })
})
