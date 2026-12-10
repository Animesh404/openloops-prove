import { ConfigurationError } from '../errors.js'
import type { ModelTurn, SkillReplies } from '../scenario.js'
import { stockDialects, type Dialect, type DialectContext } from './dialects.js'

export interface ModelCall {
  index: number
  origin: string
  chatId?: string
  text?: string
  threw?: string
  params: any
  turn?: ModelTurn
}

const NON_CONSUMING_STOCK_ORIGINS = new Set([
  'fast_responder',
  'approval_request',
  'confirmation_gate',
  'autonomous_answer',
])

export class ScriptedModel {
  private queue: ModelTurn[] = []
  private replies: SkillReplies = {}
  private readonly dialects: Record<string, Dialect>
  readonly calls: ModelCall[] = []
  onCall?: (call: ModelCall) => void
  lastError?: unknown

  constructor(dialects?: Record<string, Dialect>) {
    this.dialects = { ...stockDialects, ...dialects }
  }

  load(turns: ModelTurn[], replies: SkillReplies = {}): void {
    this.queue = [...turns]
    this.replies = { ...replies }
  }

  async chat(params: any): Promise<{
    text: string
    toolCalls: []
    stopReason: 'stop'
    usage: {
      input: number
      output: number
      cacheRead: number
      cacheWrite: number
      totalTokens: number
      costInUsd: number
    }
  }> {
    const origin = params?.origin ?? 'reasoning_engine'
    const dialect = this.dialects[origin]

    if (!dialect) {
      const err = new ConfigurationError(
        `No dialect for skill "${origin}". Add dialect: { ${origin}: (turn, ctx) => string } to the config.`
      )
      this.lastError = err
      throw err
    }

    const chatId =
      params?.sessionId !== undefined ? String(params.sessionId) : undefined

    let turn: ModelTurn | undefined
    const consumesTurn = !NON_CONSUMING_STOCK_ORIGINS.has(origin)
    if (consumesTurn) {
      turn = this.queue.length > 0 ? this.queue.shift() : undefined
    }

    const ctx: DialectContext = {
      origin,
      params,
      replies: this.replies,
    }

    const callRecord: ModelCall = {
      index: this.calls.length,
      origin,
      chatId,
      params,
      turn,
    }

    try {
      const text = dialect(turn, ctx)
      callRecord.text = text
      this.calls.push(callRecord)
      this.onCall?.(callRecord)

      return {
        text,
        toolCalls: [],
        stopReason: 'stop',
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          costInUsd: 0,
        },
      }
    } catch (err: any) {
      callRecord.threw = err?.message ?? String(err)
      this.calls.push(callRecord)
      this.onCall?.(callRecord)
      throw err
    }
  }

  reset(): void {
    this.queue = []
    this.replies = {}
    this.calls.length = 0
    this.lastError = undefined
  }
}
