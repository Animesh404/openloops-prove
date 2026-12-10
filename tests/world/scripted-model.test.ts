import { describe, it, expect, vi } from 'vitest'
import { ScriptedModel, type ModelCall } from '../../src/world/scripted-model.js'
import { stockDialects } from '../../src/world/dialects.js'
import { ConfigurationError } from '../../src/errors.js'
import type { ModelTurn } from '../../src/scenario.js'

describe('ScriptedModel and Dialects', () => {
  describe('Stock Dialects exact JSON rendering', () => {
    describe('reasoning_engine', () => {
      it('renders call turn', async () => {
        const model = new ScriptedModel()
        model.load([
          { kind: 'call', tool: 'my_tool', args: { foo: 'bar', count: 42 } },
        ])
        const res = await model.chat({ origin: 'reasoning_engine' })
        expect(res.text).toBe(
          JSON.stringify({
            reasoning: 'r',
            language: 'en',
            state: { next: 'x' },
            actions: [{ tool: 'my_tool', arguments: { foo: 'bar', count: 42 } }],
            activity: 'Working',
          })
        )
      })

      it('renders respond turn (no activity field)', async () => {
        const model = new ScriptedModel()
        model.load([{ kind: 'respond', answer: 'Here is the answer' }])
        const res = await model.chat({ origin: 'reasoning_engine' })
        expect(res.text).toBe(
          JSON.stringify({
            reasoning: 'r',
            language: 'en',
            state: { next: 'x' },
            actions: [{ tool: 'respond', arguments: { answer: 'Here is the answer' } }],
          })
        )
      })

      it('renders ask turn', async () => {
        const model = new ScriptedModel()
        model.load([{ kind: 'ask', question: 'Which file?' }])
        const res = await model.chat({ origin: 'reasoning_engine' })
        expect(res.text).toBe(
          JSON.stringify({
            reasoning: 'r',
            language: 'en',
            state: { next: 'x' },
            actions: [{ tool: 'ask_user', arguments: { question: 'Which file?' } }],
          })
        )
      })

      it('renders malformed turn', async () => {
        const model = new ScriptedModel()
        model.load([{ kind: 'malformed', raw: 'not a json' }])
        const res = await model.chat({ origin: 'reasoning_engine' })
        expect(res.text).toBe('not a json')
      })

      it('throws transient error when kind is throw and transient is true', async () => {
        const model = new ScriptedModel()
        model.load([{ kind: 'throw', transient: true }])
        let thrownError: any
        try {
          await model.chat({ origin: 'reasoning_engine' })
        } catch (err) {
          thrownError = err
        }
        expect(thrownError).toBeDefined()
        expect(thrownError.message).toBe('scripted model failure')
        expect(thrownError.status).toBe(529)
        expect(thrownError.isRetryable).toBe(true)
      })

      it('throws non-transient error when kind is throw and transient is false', async () => {
        const model = new ScriptedModel()
        model.load([{ kind: 'throw', transient: false }])
        let thrownError: any
        try {
          await model.chat({ origin: 'reasoning_engine' })
        } catch (err) {
          thrownError = err
        }
        expect(thrownError).toBeDefined()
        expect(thrownError.message).toBe('scripted model failure')
        expect(thrownError.status).toBe(400)
        expect(thrownError.isRetryable).toBe(false)
      })

      it('defaults to respond "done" when queue is empty', async () => {
        const model = new ScriptedModel()
        model.load([])
        const res = await model.chat({ origin: 'reasoning_engine' })
        expect(res.text).toBe(
          JSON.stringify({
            reasoning: 'r',
            language: 'en',
            state: { next: 'x' },
            actions: [{ tool: 'respond', arguments: { answer: 'done' } }],
          })
        )
      })
    })

    describe('fast_responder', () => {
      it('renders default fast_responder when no replies given', async () => {
        const model = new ScriptedModel()
        model.load([])
        const res = await model.chat({ origin: 'fast_responder' })
        expect(res.text).toBe(
          JSON.stringify({
            reasoning: 'r',
            can_answer: false,
            answer: 'fast answer',
            detected_language: 'en',
            activity: 'Working',
          })
        )
      })

      it('renders fast_responder with canAnswer: true', async () => {
        const model = new ScriptedModel()
        model.load([], { fast: { canAnswer: true } })
        const res = await model.chat({ origin: 'fast_responder' })
        expect(res.text).toBe(
          JSON.stringify({
            reasoning: 'r',
            can_answer: true,
            answer: 'fast answer',
            detected_language: 'en',
            activity: 'Working',
          })
        )
      })
    })

    describe('approval_request', () => {
      it('renders approval_request', async () => {
        const model = new ScriptedModel()
        model.load([])
        const res = await model.chat({ origin: 'approval_request' })
        expect(res.text).toBe(
          JSON.stringify({
            question: 'Do you confirm?',
          })
        )
      })
    })

    describe('confirmation_gate', () => {
      it('renders default confirmation_gate (CONFIRMED)', async () => {
        const model = new ScriptedModel()
        model.load([])
        const res = await model.chat({ origin: 'confirmation_gate' })
        expect(res.text).toBe(
          JSON.stringify({
            decision: 'CONFIRMED',
            acknowledgement: 'cancelled',
            clarification_prompt: 'please confirm',
          })
        )
      })

      it('renders confirmation_gate with DECLINED', async () => {
        const model = new ScriptedModel()
        model.load([], { gate: 'DECLINED' })
        const res = await model.chat({ origin: 'confirmation_gate' })
        expect(res.text).toBe(
          JSON.stringify({
            decision: 'DECLINED',
            acknowledgement: 'cancelled',
            clarification_prompt: 'please confirm',
          })
        )
      })

      it('renders confirmation_gate with UNCLEAR', async () => {
        const model = new ScriptedModel()
        model.load([], { gate: 'UNCLEAR' })
        const res = await model.chat({ origin: 'confirmation_gate' })
        expect(res.text).toBe(
          JSON.stringify({
            decision: 'UNCLEAR',
            acknowledgement: 'cancelled',
            clarification_prompt: 'please confirm',
          })
        )
      })
    })

    describe('autonomous_answer', () => {
      it('renders default autonomous_answer (CANNOT_DETERMINE)', async () => {
        const model = new ScriptedModel()
        model.load([])
        const res = await model.chat({ origin: 'autonomous_answer' })
        expect(res.text).toBe(
          JSON.stringify({
            reasoning: 'r',
            decision: 'CANNOT_DETERMINE',
            answer: '',
          })
        )
      })

      it('renders autonomous_answer with ANSWER', async () => {
        const model = new ScriptedModel()
        model.load([], { autonomy: 'ANSWER' })
        const res = await model.chat({ origin: 'autonomous_answer' })
        expect(res.text).toBe(
          JSON.stringify({
            reasoning: 'r',
            decision: 'ANSWER',
            answer: 'the first one',
          })
        )
      })
    })
  })

  describe('ScriptedModel behavior & rules', () => {
    it('returns standard usage and stopReason', async () => {
      const model = new ScriptedModel()
      model.load([])
      const res = await model.chat({ origin: 'reasoning_engine' })
      expect(res.stopReason).toBe('stop')
      expect(res.toolCalls).toEqual([])
      expect(res.usage).toEqual({
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        costInUsd: 0,
      })
    })

    it('records origin order, chatId, params, and text in calls', async () => {
      const model = new ScriptedModel()
      model.load([
        { kind: 'call', tool: 't1', args: {} },
        { kind: 'respond', answer: 'a1' },
      ])

      await model.chat({ origin: 'fast_responder', sessionId: 'chat-123' })
      await model.chat({ origin: 'reasoning_engine', sessionId: 456 })
      await model.chat({ origin: 'approval_request' })

      expect(model.calls).toHaveLength(3)

      expect(model.calls[0]).toMatchObject({
        index: 0,
        origin: 'fast_responder',
        chatId: 'chat-123',
        turn: undefined,
      })
      expect(model.calls[0].text).toBeDefined()

      expect(model.calls[1]).toMatchObject({
        index: 1,
        origin: 'reasoning_engine',
        chatId: '456',
        turn: { kind: 'call', tool: 't1', args: {} },
      })

      expect(model.calls[2]).toMatchObject({
        index: 2,
        origin: 'approval_request',
        chatId: undefined,
        turn: undefined,
      })
    })

    it('invokes onCall callback for successful and throwing calls', async () => {
      const onCall = vi.fn()
      const model = new ScriptedModel()
      model.onCall = onCall
      model.load([{ kind: 'throw', transient: false }])

      await model.chat({ origin: 'fast_responder' })
      expect(onCall).toHaveBeenCalledTimes(1)
      expect(onCall).toHaveBeenLastCalledWith(
        expect.objectContaining({ index: 0, origin: 'fast_responder' })
      )

      await expect(model.chat({ origin: 'reasoning_engine' })).rejects.toThrow(
        'scripted model failure'
      )
      expect(onCall).toHaveBeenCalledTimes(2)
      expect(onCall).toHaveBeenLastCalledWith(
        expect.objectContaining({
          index: 1,
          origin: 'reasoning_engine',
          threw: 'scripted model failure',
        })
      )
      expect(model.calls[1].threw).toBe('scripted model failure')
    })

    it('load then three reasoning_engine calls on a two-turn queue returns turn 1, turn 2, then respond fallback', async () => {
      const model = new ScriptedModel()
      const turn1: ModelTurn = { kind: 'call', tool: 'step1', args: {} }
      const turn2: ModelTurn = { kind: 'respond', answer: 'finished' }
      model.load([turn1, turn2])

      const res1 = await model.chat({ origin: 'reasoning_engine' })
      const res2 = await model.chat({ origin: 'reasoning_engine' })
      const res3 = await model.chat({ origin: 'reasoning_engine' })

      expect(res1.text).toContain('step1')
      expect(res2.text).toContain('finished')
      expect(res3.text).toBe(
        JSON.stringify({
          reasoning: 'r',
          language: 'en',
          state: { next: 'x' },
          actions: [{ tool: 'respond', arguments: { answer: 'done' } }],
        })
      )
      expect(model.calls).toHaveLength(3)
      expect(model.calls[0].turn).toEqual(turn1)
      expect(model.calls[1].turn).toEqual(turn2)
      expect(model.calls[2].turn).toBeUndefined()
    })

    it('non-consuming stock skills do not consume turns from the queue', async () => {
      const model = new ScriptedModel()
      const turn1: ModelTurn = { kind: 'respond', answer: 'not consumed yet' }
      model.load([turn1])

      await model.chat({ origin: 'fast_responder' })
      await model.chat({ origin: 'approval_request' })
      await model.chat({ origin: 'confirmation_gate' })
      await model.chat({ origin: 'autonomous_answer' })

      const res = await model.chat({ origin: 'reasoning_engine' })
      expect(res.text).toContain('not consumed yet')
      expect(model.calls[4].turn).toEqual(turn1)
    })

    it('unknown origin my_skill rejects with ConfigurationError naming my_skill (Review Focus 2)', async () => {
      const model = new ScriptedModel()
      model.load([])

      await expect(model.chat({ origin: 'my_skill' })).rejects.toThrow(
        ConfigurationError
      )
      await expect(model.chat({ origin: 'my_skill' })).rejects.toThrow(
        'No dialect for skill "my_skill". Add dialect: { my_skill: (turn, ctx) => string } to the config.'
      )
    })

    it('custom dialect passed to constructor is used for my_skill and receives the queued turn', async () => {
      const customDialect = vi.fn((turn, ctx) => {
        return `custom: ${turn ? turn.kind : 'none'}, origin: ${ctx.origin}`
      })

      const model = new ScriptedModel({
        my_skill: customDialect,
      })

      const turn: ModelTurn = { kind: 'respond', answer: 'custom turn' }
      model.load([turn])

      const res = await model.chat({ origin: 'my_skill', sessionId: 'sess-1' })

      expect(customDialect).toHaveBeenCalledWith(
        turn,
        expect.objectContaining({ origin: 'my_skill' })
      )
      expect(res.text).toBe('custom: respond, origin: my_skill')
      expect(model.calls[0].turn).toEqual(turn)
      expect(model.calls[0].chatId).toBe('sess-1')

      // Second call when queue is empty
      const res2 = await model.chat({ origin: 'my_skill' })
      expect(res2.text).toBe('custom: none, origin: my_skill')
      expect(model.calls[1].turn).toBeUndefined()
    })

    it('reset clears queue, replies, and calls', async () => {
      const model = new ScriptedModel()
      model.load([{ kind: 'call', tool: 't', args: {} }], {
        gate: 'DECLINED',
      })
      await model.chat({ origin: 'reasoning_engine' })
      expect(model.calls).toHaveLength(1)

      model.reset()
      expect(model.calls).toHaveLength(0)

      // Now queue should be empty -> fallback
      const res = await model.chat({ origin: 'reasoning_engine' })
      expect(res.text).toContain('done')

      // replies reset -> default gate is CONFIRMED
      const gateRes = await model.chat({ origin: 'confirmation_gate' })
      expect(gateRes.text).toContain('CONFIRMED')
    })
  })
})
