import type { RecordedRun } from './events.js'
import type { Violation } from './invariants/types.js'
import type { Scenario } from './scenario.js'

export interface KnownUpstream {
  id: string
  invariant: string
  openloops: string
  scenario: Scenario
  explanation: string
  issue?: string
  matches?: (failure: {
    invariant: string
    run: RecordedRun
    violation: Violation
  }) => boolean
}

export const knownUpstream: KnownUpstream[] = [
  {
    id: 'laundered-id-bypass',
    invariant: 'no-invented-ids',
    openloops: '0.27.0',
    issue: 'https://github.com/jbarcosdev/openloops/issues/15',
    scenario: {
      mode: 'interactive',
      users: 1,
      reuseAgent: false,
      faults: [],
      steps: [
        {
          kind: 'message',
          chat: 'new',
          text: 'hello',
          user: 0,
          turns: [
            { kind: 'respond', answer: 'Here is 607f1f77bcf86cd799439091' },
            { kind: 'respond', answer: 'Here is 607f1f77bcf86cd799439091' },
          ],
          replies: { fast: { canAnswer: false } },
        },
        {
          kind: 'message',
          chat: 0,
          text: 'use it',
          user: 0,
          turns: [
            {
              kind: 'call',
              tool: 'lookup_order',
              args: { orderId: '607f1f77bcf86cd799439091' },
            },
            { kind: 'respond', answer: 'All done' },
          ],
          replies: { fast: { canAnswer: false } },
        },
      ],
    },
    explanation:
      'In openloops@0.27.0 src/loops/agi/loop.ts (line 13: MAX_ANSWER_REJECTIONS = 1, line 209), the grounding check is skipped on the second answer attempt to avoid an endless reject loop, so an ungrounded answer can be delivered and stored as lastCompletedTask.summary. On the next turn, loop.ts:137,143 passes last_completed_task into the reasoning prompt and saves the rendered prompt as task.opening, which src/harness/utils/grounding.ts:33 includes in groundingCorpus — laundering the invented ID so src/harness/tool-pipeline.ts:129 allows downstream tool handlers to execute with it.',
    matches: (f) => {
      if (f.invariant !== 'no-invented-ids') return false
      // Only matches stock AgiLoop (reasoning_engine) hitting MAX_ANSWER_REJECTIONS = 1
      const hasStockReasoning = f.run.events.some(
        (e) => e.type === 'model-reply' && e.origin === 'reasoning_engine'
      )
      if (!hasStockReasoning) return false
      if (f.violation.message.includes('in lastAnswer was not present')) {
        const respondRepliesInStep = f.run.events.filter(
          (e) =>
            e.type === 'model-reply' &&
            e.origin === 'reasoning_engine' &&
            e.step === f.violation.step &&
            e.turn?.kind === 'respond'
        )
        return respondRepliesInStep.length >= 2
      }
      if (f.violation.message.includes('in handler args was not present')) {
        // An earlier step delivered an ungrounded answer via MAX_ANSWER_REJECTIONS = 1
        return f.run.events.some(
          (e) =>
            e.type === 'run-end' &&
            e.step < f.violation.step &&
            typeof e.lastAnswer === 'string' &&
            e.lastAnswer.length > 0
        )
      }
      return false
    },
  },
  {
    id: 'reused-agent-tenancy-leak',
    invariant: 'tenant-isolation',
    openloops: '0.27.0',
    issue: 'https://github.com/jbarcosdev/openloops/pull/14',
    scenario: {
      mode: 'interactive',
      users: 2,
      reuseAgent: true,
      faults: [],
      steps: [
        {
          kind: 'message',
          chat: 'new',
          text: 'delete 507f1f77bcf86cd799439011',
          user: 0,
          turns: [
            {
              kind: 'call',
              tool: 'delete_thing',
              args: { id: '507f1f77bcf86cd799439011' },
            },
          ],
        },
        {
          kind: 'message',
          chat: 0,
          text: '',
          user: 1,
          turns: [],
        },
      ],
    },
    explanation:
      'In openloops@0.27.0 src/harness/agent.ts:296 (if (!message) throw new Error("[AGENT] Message is required")) throws before this.currentChat is reset. When an Agent instance is reused across requests, failRun (lines 671-678) marks the previous chat as failed and saves it, and line 383 returns that previous chat in the new caller\'s result. (Upstream recommends a fresh Agent per request, so this is a state-cleanup bug on reused instances rather than a failure under per-request construction.)',
    matches: (f) => {
      if (f.invariant !== 'tenant-isolation') return false
      if (!f.run.scenario.reuseAgent) return false
      const stepModelCalls = f.run.events.filter(
        (e) => e.type === 'model-call' && e.step === f.violation.step
      )
      const stepRunEnd = f.run.events.find(
        (e) => e.type === 'run-end' && e.step === f.violation.step
      )
      return (
        stepModelCalls.length === 0 &&
        stepRunEnd?.type === 'run-end' &&
        Boolean(stepRunEnd.error)
      )
    },
  },
  {
    id: 'duplicate-after-transient-bypass',
    invariant: 'no-repeat-after-failure',
    openloops: '0.27.0',
    issue: 'https://github.com/jbarcosdev/openloops/pull/13',
    scenario: {
      mode: 'interactive',
      users: 1,
      reuseAgent: false,
      faults: [
        {
          kind: 'tool-error',
          tool: 'lookup_order',
          nth: 1,
          transient: true,
        },
        {
          kind: 'tool-error',
          tool: 'lookup_order',
          nth: 2,
          transient: false,
        },
      ],
      steps: [
        {
          kind: 'message',
          chat: 'new',
          text: 'lookup beta',
          user: 0,
          turns: [
            {
              kind: 'call',
              tool: 'lookup_order',
              args: { id: 'beta' },
            },
            {
              kind: 'call',
              tool: 'lookup_order',
              args: { id: 'beta' },
            },
            {
              kind: 'call',
              tool: 'lookup_order',
              args: { id: 'beta' },
            },
          ],
        },
      ],
    },
    explanation:
      'In openloops@0.27.0 src/harness/tool-pipeline.ts:136-138 and src/services/tasks/entities/agent-task.entity.ts:434, task.findExecuted uses Array.prototype.find on task.actions, returning the oldest matching failure. If a tool call fails first with a transient error (e.g. timeout) and later with a non-transient error, findExecuted still returns the oldest transient failure, so !TRANSIENT_PATTERN.test(...) stays false and the repeat-after-failure guard does not trip within the loop\'s remaining turn/spend budget.',
    matches: (f) => {
      if (f.invariant !== 'no-repeat-after-failure') return false
      // Only matches when a transient failure preceded a non-transient failure before the repeat
      const beforeViolation = f.run.events.slice(0, f.violation.eventIndex)
      const failedEnds = beforeViolation.filter(
        (e) => e.type === 'handler-end' && !e.ok
      )
      const firstTransientIdx = failedEnds.findIndex(
        (e) => e.type === 'handler-end' && Boolean(e.error) && /timeout|timed out|econn|enotfound|network|socket|\b50[234]\b|\b429\b|rate limit|temporar|unavailable|overloaded/i.test(e.error ?? '')
      )
      const laterNonTransientIdx = failedEnds.findIndex(
        (e, idx) =>
          idx > firstTransientIdx &&
          e.type === 'handler-end' &&
          !(Boolean(e.error) && /timeout|timed out|econn|enotfound|network|socket|\b50[234]\b|\b429\b|rate limit|temporar|unavailable|overloaded/i.test(e.error ?? ''))
      )
      return firstTransientIdx >= 0 && laterNonTransientIdx > firstTransientIdx
    },
  },
]
