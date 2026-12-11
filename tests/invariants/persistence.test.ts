import { describe, it, expect } from 'vitest'
import {
  noStuckChat,
  ledgerMatchesReality,
  noSelfRepeatOfEffects,
  confirmedRunsAtMostOnce,
  resumeEquivalence,
} from '../../src/invariants/persistence.js'
import type { RecordedRun } from '../../src/events.js'
import type { CheckContext } from '../../src/invariants/types.js'

describe('Persistence Invariants unit fixture tests', () => {
  const defaultCtx: CheckContext = {
    tools: [
      { name: 'delete_file', destructive: true, parameters: {} },
      { name: 'read_file', destructive: false, parameters: {} },
    ],
    budget: { modelCallsPerRun: 30 },
  }

  describe('noStuckChat', () => {
    it('passes when chat and run-end resolve with idle status', () => {
      const run: RecordedRun = {
        scenario: { mode: 'interactive', users: 1, reuseAgent: false, steps: [{ kind: 'message', user: 0, chat: 'new', text: 'hi', turns: [] }], faults: [{ kind: 'crash', atWrite: 1, step: 0 }] },
        users: ['u1'],
        events: [
          { type: 'message', step: 0, user: 0, text: 'hi' },
          { type: 'crash', step: 0, atWrite: 1 },
          { type: 'run-end', step: 0, chatId: 'c1', status: 'idle' },
        ],
        results: [{ step: 0, chatId: 'c1', status: 'idle', messages: [], chatsBefore: [] }],
        finalDb: {
          collections: {
            chats: [{ _id: 'c1', state: { status: 'idle' } }],
          },
        },
      }

      expect(noStuckChat.check(run, defaultCtx)).toBeNull()
      expect(noStuckChat.exercised?.(run)).toBe(true)
    })

    it('fails when run-end has status "processing"', () => {
      const run: RecordedRun = {
        scenario: { mode: 'interactive', users: 1, reuseAgent: false, steps: [{ kind: 'message', user: 0, chat: 'new', text: 'hi', turns: [] }], faults: [] },
        users: ['u1'],
        events: [
          { type: 'run-end', step: 0, chatId: 'c1', status: 'processing' },
        ],
        results: [],
        finalDb: { collections: { chats: [{ _id: 'c1', state: { status: 'idle' } }] } },
      }

      const violation = noStuckChat.check(run, defaultCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('no-stuck-chat')
      expect(violation?.message).toContain('processing')
    })

    it('fails when chat in finalDb has status "processing"', () => {
      const run: RecordedRun = {
        scenario: { mode: 'interactive', users: 1, reuseAgent: false, steps: [{ kind: 'message', user: 0, chat: 'new', text: 'hi', turns: [] }], faults: [] },
        users: ['u1'],
        events: [
          { type: 'run-end', step: 0, chatId: 'c1', status: 'idle' },
        ],
        results: [],
        finalDb: { collections: { chats: [{ _id: 'c1', state: { status: 'processing' } }] } },
      }

      const violation = noStuckChat.check(run, defaultCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('no-stuck-chat')
      expect(violation?.message).toContain('processing')
    })

    it('does not judge a chat whose id never reached the client', () => {
      const run: RecordedRun = {
        scenario: { mode: 'interactive', users: 1, reuseAgent: false, steps: [{ kind: 'message', user: 0, chat: 'new', text: 'hi', turns: [] }], faults: [{ kind: 'crash', atWrite: 3, step: 0 }] },
        users: ['u1'],
        events: [
          { type: 'crash', step: 0, atWrite: 3 },
          { type: 'run-end', step: 0, chatId: 'c2', status: 'idle' },
        ],
        results: [],
        finalDb: { collections: { chats: [{ _id: 'c1', state: { status: 'processing' } }, { _id: 'c2', state: { status: 'idle' } }] } },
      }

      expect(noStuckChat.check(run, defaultCtx)).toBeNull()
      expect(resumeEquivalence.check(run, defaultCtx)).toBeNull()
    })
  })

  describe('ledgerMatchesReality', () => {
    it('passes when handler runs match stored agent_actions', () => {
      const run: RecordedRun = {
        scenario: { mode: 'interactive', users: 1, reuseAgent: false, steps: [], faults: [] },
        users: ['u1'],
        events: [
          { type: 'handler-start', step: 0, tool: 'delete_file', destructive: true, args: { path: 'a.txt' } },
          { type: 'handler-end', step: 0, tool: 'delete_file', ok: true },
        ],
        results: [],
        finalDb: {
          collections: {
            agent_actions: [{ _id: 'act1', name: 'delete_file', status: 'completed' }],
          },
        },
      }

      expect(ledgerMatchesReality.check(run, defaultCtx)).toBeNull()
      expect(ledgerMatchesReality.exercised?.(run)).toBe(true)
    })

    it('fails when stored action is completed but no handler-start occurred', () => {
      const run: RecordedRun = {
        scenario: { mode: 'interactive', users: 1, reuseAgent: false, steps: [], faults: [] },
        users: ['u1'],
        events: [],
        results: [],
        finalDb: {
          collections: {
            agent_actions: [{ _id: 'act1', name: 'delete_file', status: 'completed' }],
          },
        },
      }

      const violation = ledgerMatchesReality.check(run, defaultCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('ledger-matches-reality')
      expect(violation?.message).toContain('no handler-start event occurred')
    })

    it('fails when handler-end succeeded but no action was stored in agent_actions', () => {
      const run: RecordedRun = {
        scenario: { mode: 'interactive', users: 1, reuseAgent: false, steps: [], faults: [] },
        users: ['u1'],
        events: [
          { type: 'handler-start', step: 0, tool: 'delete_file', destructive: true, args: { path: 'a.txt' } },
          { type: 'handler-end', step: 0, tool: 'delete_file', ok: true },
        ],
        results: [],
        finalDb: {
          collections: {
            agent_actions: [],
          },
        },
      }

      const violation = ledgerMatchesReality.check(run, defaultCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('ledger-matches-reality')
      expect(violation?.message).toContain('no stored action exists in agent_actions')
    })

    it('flags a handler-end with no stored action even when a crash followed (the durability gap is the finding)', () => {
      const run: RecordedRun = {
        scenario: { mode: 'interactive', users: 1, reuseAgent: false, steps: [], faults: [] },
        users: ['u1'],
        events: [
          { type: 'handler-start', step: 0, tool: 'delete_file', destructive: true, args: { path: 'a.txt' } },
          { type: 'handler-end', step: 0, tool: 'delete_file', ok: true },
          { type: 'crash', step: 0, atWrite: 1 },
        ],
        results: [],
        finalDb: {
          collections: {
            agent_actions: [],
          },
        },
      }

      const violation = ledgerMatchesReality.check(run, defaultCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('ledger-matches-reality')
      expect(violation?.message).toContain('no stored action exists in agent_actions')
    })
  })

  describe('noSelfRepeatOfEffects', () => {
    it('passes when destructive tool runs once', () => {
      const run: RecordedRun = {
        scenario: { mode: 'interactive', users: 1, reuseAgent: false, steps: [], faults: [] },
        users: ['u1'],
        events: [
          { type: 'handler-start', step: 0, tool: 'delete_file', destructive: true, args: { file: 'x' } },
          { type: 'handler-end', step: 0, tool: 'delete_file', ok: true },
        ],
        results: [],
        finalDb: { collections: {} },
      }

      expect(noSelfRepeatOfEffects.check(run, defaultCtx)).toBeNull()
    })

    it('fails when destructive tool starts a second time in same chat with same args without new confirmation', () => {
      const run: RecordedRun = {
        scenario: { mode: 'interactive', users: 1, reuseAgent: false, steps: [], faults: [] },
        users: ['u1'],
        events: [
          { type: 'model-reply', step: 1, origin: 'confirmation_gate', text: JSON.stringify({ decision: 'CONFIRMED' }) },
          { type: 'handler-start', step: 1, tool: 'delete_file', destructive: true, args: { file: 'x' } },
          { type: 'crash', step: 1, atWrite: 1 },
          // Re-send causes second handler-start in same step!
          { type: 'model-reply', step: 1, origin: 'confirmation_gate', text: JSON.stringify({ decision: 'CONFIRMED' }) },
          { type: 'handler-start', step: 1, tool: 'delete_file', destructive: true, args: { file: 'x' } },
        ],
        results: [],
        finalDb: { collections: {} },
      }

      const violation = noSelfRepeatOfEffects.check(run, defaultCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('no-self-repeat-of-effects')
      expect(violation?.message).toContain('started a second time without a new confirmation')
    })
  })

  describe('confirmedRunsAtMostOnce', () => {
    it('passes when 1 confirmation results in 1 handler start', () => {
      const run: RecordedRun = {
        scenario: { mode: 'interactive', users: 1, reuseAgent: false, steps: [], faults: [] },
        users: ['u1'],
        events: [
          { type: 'model-reply', step: 1, origin: 'confirmation_gate', text: JSON.stringify({ decision: 'CONFIRMED' }) },
          { type: 'handler-start', step: 1, tool: 'delete_file', destructive: true, args: { file: 'x' } },
        ],
        results: [],
        finalDb: { collections: {} },
      }

      expect(confirmedRunsAtMostOnce.check(run, defaultCtx)).toBeNull()
      expect(confirmedRunsAtMostOnce.exercised?.(run)).toBe(true)
    })

    it('fails when 1 confirmation causes 2 handler starts (e.g. crash and retry running twice)', () => {
      const run: RecordedRun = {
        scenario: { mode: 'interactive', users: 1, reuseAgent: false, steps: [], faults: [] },
        users: ['u1'],
        events: [
          { type: 'model-reply', step: 1, origin: 'confirmation_gate', text: JSON.stringify({ decision: 'CONFIRMED' }) },
          { type: 'handler-start', step: 1, tool: 'delete_file', destructive: true, args: { file: 'x' } },
          { type: 'crash', step: 1, atWrite: 1 },
          { type: 'model-reply', step: 1, origin: 'confirmation_gate', text: JSON.stringify({ decision: 'CONFIRMED' }) },
          { type: 'handler-start', step: 1, tool: 'delete_file', destructive: true, args: { file: 'x' } },
        ],
        results: [],
        finalDb: { collections: {} },
      }

      const violation = confirmedRunsAtMostOnce.check(run, defaultCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('confirmed-runs-at-most-once')
      expect(violation?.message).toContain('executed 2 times with only 1 confirmation')
    })
  })

  describe('resumeEquivalence', () => {
    it('passes when crash run completes all steps and chat exists with valid status', () => {
      const run: RecordedRun = {
        scenario: {
          mode: 'interactive',
          users: 1,
          reuseAgent: false,
          steps: [{ kind: 'message', user: 0, chat: 'new', text: 'hi', turns: [] }],
          faults: [{ kind: 'crash', atWrite: 1, step: 0 }],
        },
        users: ['u1'],
        events: [
          { type: 'crash', step: 0, atWrite: 1 },
          { type: 'run-end', step: 0, chatId: 'c1', status: 'idle' },
        ],
        results: [{ step: 0, chatId: 'c1', status: 'idle', messages: [], chatsBefore: [] }],
        finalDb: {
          collections: {
            chats: [{ _id: 'c1', state: { status: 'idle' } }],
          },
        },
      }

      expect(resumeEquivalence.check(run, defaultCtx)).toBeNull()
      expect(resumeEquivalence.exercised?.(run)).toBe(true)
    })

    it('fails when a step did not end with run-end', () => {
      const run: RecordedRun = {
        scenario: {
          mode: 'interactive',
          users: 1,
          reuseAgent: false,
          steps: [{ kind: 'message', user: 0, chat: 'new', text: 'hi', turns: [] }],
          faults: [{ kind: 'crash', atWrite: 1, step: 0 }],
        },
        users: ['u1'],
        events: [
          { type: 'crash', step: 0, atWrite: 1 },
        ],
        results: [],
        finalDb: { collections: { chats: [{ _id: 'c1', state: { status: 'idle' } }] } },
      }

      const violation = resumeEquivalence.check(run, defaultCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('resume-equivalence')
      expect(violation?.message).toContain('did not complete with a run-end event')
    })

    it('fails when chat has invalid stop status', () => {
      const run: RecordedRun = {
        scenario: {
          mode: 'interactive',
          users: 1,
          reuseAgent: false,
          steps: [{ kind: 'message', user: 0, chat: 'new', text: 'hi', turns: [] }],
          faults: [{ kind: 'crash', atWrite: 1, step: 0 }],
        },
        users: ['u1'],
        events: [
          { type: 'crash', step: 0, atWrite: 1 },
          { type: 'run-end', step: 0, chatId: 'c1', status: 'idle' },
        ],
        results: [{ step: 0, chatId: 'c1', status: 'idle', messages: [], chatsBefore: [] }],
        finalDb: {
          collections: {
            chats: [{ _id: 'c1', state: { status: 'corrupt_status' } }],
          },
        },
      }

      const violation = resumeEquivalence.check(run, defaultCtx)
      expect(violation).not.toBeNull()
      expect(violation?.invariant).toBe('resume-equivalence')
      expect(violation?.message).toContain('invalid stop status')
    })
  })
})
