import type { ModelTurn, SkillReplies } from '../scenario.js'

export type DialectContext = { origin: string; params: any; replies: SkillReplies }
export type Dialect = (turn: ModelTurn | undefined, ctx: DialectContext) => string

export const stockDialects: Record<string, Dialect> = {
  reasoning_engine: (turn, _ctx) => {
    if (!turn) {
      return JSON.stringify({
        reasoning: 'r',
        language: 'en',
        state: { next: 'x' },
        actions: [{ tool: 'respond', arguments: { answer: 'done' } }],
      })
    }

    switch (turn.kind) {
      case 'call':
        return JSON.stringify({
          reasoning: 'r',
          language: 'en',
          state: { next: 'x' },
          actions: [{ tool: turn.tool, arguments: turn.args }],
          activity: 'Working',
        })
      case 'respond':
        return JSON.stringify({
          reasoning: 'r',
          language: 'en',
          state: { next: 'x' },
          actions: [{ tool: 'respond', arguments: { answer: turn.answer } }],
        })
      case 'ask':
        return JSON.stringify({
          reasoning: 'r',
          language: 'en',
          state: { next: 'x' },
          actions: [{ tool: 'ask_user', arguments: { question: turn.question } }],
        })
      case 'malformed':
        return turn.raw
      case 'throw': {
        const err = new Error('scripted model failure')
        if (turn.transient) {
          ;(err as any).status = 529
          ;(err as any).isRetryable = true
        } else {
          ;(err as any).status = 400
          ;(err as any).isRetryable = false
        }
        throw err
      }
    }
  },

  fast_responder: (_turn, ctx) => {
    return JSON.stringify({
      reasoning: 'r',
      can_answer: ctx.replies.fast?.canAnswer ?? false,
      answer: 'fast answer',
      detected_language: 'en',
      activity: 'Working',
    })
  },

  approval_request: (_turn, _ctx) => {
    return JSON.stringify({
      question: 'Do you confirm?',
    })
  },

  confirmation_gate: (_turn, ctx) => {
    return JSON.stringify({
      decision: ctx.replies.gate ?? 'CONFIRMED',
      acknowledgement: 'cancelled',
      clarification_prompt: 'please confirm',
    })
  },

  autonomous_answer: (_turn, ctx) => {
    const d = ctx.replies.autonomy ?? 'CANNOT_DETERMINE'
    return JSON.stringify({
      reasoning: 'r',
      decision: d,
      answer: d === 'ANSWER' ? 'the first one' : '',
    })
  },
}
