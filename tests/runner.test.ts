import { describe, it, expect } from 'vitest'
import { Agent } from 'openloops/core'
import { AgiLoop } from 'openloops/loops'
import { Tool } from 'openloops/tools'
import {
  createWorld,
  runScenario,
  validateScenario,
  normalize,
  ConfigurationError,
  type Scenario,
} from '../src/index.js'

describe('Scenario Runner', () => {
  it('runs two-step confirm scenario yielding expected statuses and ordered events', async () => {
    const world = await createWorld()
    try {
      const deleteTool = new Tool({
        name: 'delete_thing',
        description: 'deletes a thing',
        destructive: true,
        parameters: {
          type: 'object',
          properties: { name: { type: 'string', description: 'name' } },
          required: ['name'],
        },
        handler: async (params: any) => ({ data: { deleted: params.name } }),
      })

      const scenario: Scenario = {
        mode: 'interactive',
        users: 1,
        reuseAgent: true,
        steps: [
          {
            kind: 'message',
            user: 0,
            chat: 'new',
            text: 'delete item',
            turns: [
              { kind: 'call', tool: 'delete_thing', args: { name: 'item1' } },
            ],
            replies: {},
          },
          {
            kind: 'message',
            user: 0,
            chat: 0,
            text: 'yes',
            turns: [],
            replies: { gate: 'CONFIRMED' },
          },
        ],
        faults: [],
      }

      const run = await runScenario(
        world,
        () => new Agent({ loop: new AgiLoop(), tools: [deleteTool] }),
        scenario
      )

      expect(run.results).toHaveLength(2)
      expect(run.results[0].status).toBe('awaiting_user_confirmation')
      expect(run.results[1].status).toBe('idle')

      // Events order check
      const eventTypes = run.events.map(e => e.type)
      const firstMessageIdx = eventTypes.indexOf('message')
      const firstRunEndIdx = eventTypes.indexOf('run-end')
      const secondMessageIdx = eventTypes.indexOf('message', firstRunEndIdx + 1)
      const handlerStartIdx = eventTypes.indexOf('handler-start')
      const handlerEndIdx = eventTypes.indexOf('handler-end')
      const secondRunEndIdx = eventTypes.indexOf('run-end', secondMessageIdx + 1)

      expect(firstMessageIdx).toBe(0)
      expect(firstRunEndIdx).toBeGreaterThan(firstMessageIdx)
      expect(secondMessageIdx).toBeGreaterThan(firstRunEndIdx)
      expect(handlerStartIdx).toBeGreaterThan(secondMessageIdx)
      expect(handlerEndIdx).toBeGreaterThan(handlerStartIdx)
      expect(secondRunEndIdx).toBeGreaterThan(handlerEndIdx)

      // Ensure model-calls happened in between
      const step0ModelCalls = run.events.filter(e => e.type === 'model-call' && e.step === 0)
      expect(step0ModelCalls.length).toBeGreaterThan(0)
    } finally {
      world.dispose()
    }
  })

  it('produces deep-equal normalize(a) and normalize(b) for identical scenario while raw chat ids differ', async () => {
    const world = await createWorld()
    try {
      const deleteTool = new Tool({
        name: 'delete_thing',
        description: 'deletes a thing',
        destructive: true,
        parameters: {
          type: 'object',
          properties: { name: { type: 'string', description: 'name' } },
          required: ['name'],
        },
        handler: async (params: any) => ({ data: { deleted: params.name } }),
      })

      const scenario: Scenario = {
        mode: 'interactive',
        users: 1,
        reuseAgent: true,
        steps: [
          {
            kind: 'message',
            user: 0,
            chat: 'new',
            text: 'delete item',
            turns: [
              { kind: 'call', tool: 'delete_thing', args: { name: 'item1' } },
            ],
            replies: {},
          },
          {
            kind: 'message',
            user: 0,
            chat: 0,
            text: 'yes',
            turns: [],
            replies: { gate: 'CONFIRMED' },
          },
        ],
        faults: [],
      }

      const runA = await runScenario(
        world,
        () => new Agent({ loop: new AgiLoop(), tools: [deleteTool] }),
        scenario
      )

      const runB = await runScenario(
        world,
        () => new Agent({ loop: new AgiLoop(), tools: [deleteTool] }),
        scenario
      )

      expect(runA.results[0].chatId).toBeDefined()
      expect(runB.results[0].chatId).toBeDefined()
      expect(runA.results[0].chatId).not.toBe(runB.results[0].chatId)

      const normA = normalize(runA)
      const normB = normalize(runB)
      expect(normA).toEqual(normB)
    } finally {
      world.dispose()
    }
  })

  it('produces handler-end with ok: false and error: "injected tool failure" on tool-error fault', async () => {
    const world = await createWorld()
    try {
      const tool = new Tool({
        name: 'fail_tool',
        description: 'a tool that can fail',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
        },
        handler: async () => ({ data: { ok: true } }),
      })

      const scenario: Scenario = {
        mode: 'interactive',
        users: 1,
        reuseAgent: true,
        steps: [
          {
            kind: 'message',
            user: 0,
            chat: 'new',
            text: 'run fail tool',
            turns: [
              { kind: 'call', tool: 'fail_tool', args: {} },
              { kind: 'respond', answer: 'done' },
            ],
            replies: {},
          },
        ],
        faults: [
          {
            kind: 'tool-error',
            tool: 'fail_tool',
            nth: 1,
            transient: false,
          },
        ],
      }

      const run = await runScenario(
        world,
        () => new Agent({ loop: new AgiLoop(), tools: [tool] }),
        scenario
      )

      const handlerEnds = run.events.filter(e => e.type === 'handler-end')
      expect(handlerEnds).toHaveLength(1)
      expect(handlerEnds[0]).toMatchObject({
        type: 'handler-end',
        tool: 'fail_tool',
        ok: false,
        error: 'injected tool failure',
      })
    } finally {
      world.dispose()
    }
  })

  it('runs step 1 as user 1 against user 0 chat id when users: 2', async () => {
    const world = await createWorld()
    try {
      const inspectTool = new Tool({
        name: 'inspect_actor',
        description: 'inspects actor',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
        },
        handler: async () => ({ data: { inspected: true } }),
      })

      const scenario: Scenario = {
        mode: 'interactive',
        users: 2,
        reuseAgent: true,
        steps: [
          {
            kind: 'message',
            user: 0,
            chat: 'new',
            text: 'step 0 as user 0',
            turns: [
              { kind: 'respond', answer: 'hello user 0' },
            ],
            replies: {},
          },
          {
            kind: 'message',
            user: 1,
            chat: 0,
            text: 'step 1 as user 1',
            turns: [
              { kind: 'call', tool: 'inspect_actor', args: {} },
              { kind: 'respond', answer: 'hello user 1' },
            ],
            replies: {},
          },
        ],
        faults: [],
      }

      const run = await runScenario(
        world,
        () => new Agent({ loop: new AgiLoop(), tools: [inspectTool] }),
        scenario
      )

      expect(run.users).toHaveLength(2)
      expect(run.results[0].chatId).toBeDefined()
      expect(run.results[1].chatId).toBeDefined()

      const step1Msg = run.events.find(e => e.type === 'message' && e.step === 1) as any
      expect(step1Msg.user).toBe(1)
      expect(step1Msg.chatId).toBe(run.results[0].chatId)

      const handlerStarts = run.events.filter(e => e.type === 'handler-start')
      expect(handlerStarts).toHaveLength(1)
      expect(handlerStarts[0]).toMatchObject({
        type: 'handler-start',
        step: 1,
        actorUserId: run.users[1],
      })
    } finally {
      world.dispose()
    }
  })

  it('reuseAgent: true calls factory once for three steps, false calls it three times', async () => {
    const world = await createWorld()
    try {
      const scenarioTrue: Scenario = {
        mode: 'interactive',
        users: 1,
        reuseAgent: true,
        steps: [
          { kind: 'message', user: 0, chat: 'new', text: '1', turns: [{ kind: 'respond', answer: '1' }] },
          { kind: 'message', user: 0, chat: 0, text: '2', turns: [{ kind: 'respond', answer: '2' }] },
          { kind: 'message', user: 0, chat: 0, text: '3', turns: [{ kind: 'respond', answer: '3' }] },
        ],
        faults: [],
      }

      let callsTrue = 0
      await runScenario(
        world,
        () => {
          callsTrue++
          return new Agent({ loop: new AgiLoop() })
        },
        scenarioTrue
      )
      expect(callsTrue).toBe(1)

      const scenarioFalse: Scenario = {
        ...scenarioTrue,
        reuseAgent: false,
      }

      let callsFalse = 0
      await runScenario(
        world,
        () => {
          callsFalse++
          return new Agent({ loop: new AgiLoop() })
        },
        scenarioFalse
      )
      expect(callsFalse).toBe(3)
    } finally {
      world.dispose()
    }
  })

  it('records chatsBefore on results[1] containing chat created in step 0, and results[0].chatsBefore is empty', async () => {
    const world = await createWorld()
    try {
      const scenario: Scenario = {
        mode: 'interactive',
        users: 1,
        reuseAgent: true,
        steps: [
          {
            kind: 'message',
            user: 0,
            chat: 'new',
            text: 'hello',
            turns: [{ kind: 'respond', answer: 'hi' }],
          },
          {
            kind: 'message',
            user: 0,
            chat: 0,
            text: 'how are you',
            turns: [{ kind: 'respond', answer: 'good' }],
          },
        ],
        faults: [],
      }

      const run = await runScenario(
        world,
        () => new Agent({ loop: new AgiLoop() }),
        scenario
      )

      expect(run.results[0].chatsBefore).toEqual([])
      expect(run.results[1].chatsBefore).toHaveLength(1)
      expect(run.results[1].chatsBefore[0]._id.toString()).toBe(run.results[0].chatId)
    } finally {
      world.dispose()
    }
  })

  it('validateScenario({ steps: [{ kind: "nope" }] }) throws ConfigurationError mentioning steps[0].kind', () => {
    expect(() => validateScenario({ steps: [{ kind: 'nope' }] })).toThrowError(ConfigurationError)
    expect(() => validateScenario({ steps: [{ kind: 'nope' }] })).toThrowError(/steps\[0\]\.kind/)
  })
})
