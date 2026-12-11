import type { Doc, Snapshot } from './world/memory-mongo.js'
import type { ModelTurn, Scenario } from './scenario.js'

export type RunEvent =
  | { type: 'message'; step: number; user: number; chatId?: string; text: string }
  | { type: 'model-call'; step: number; origin: string; chatId?: string }
  | { type: 'model-reply'; step: number; origin: string; text?: string; threw?: string; turn?: ModelTurn }
  | { type: 'handler-start'; step: number; tool: string; destructive: boolean; args: unknown; actorUserId?: string; chatStatus?: string }
  | { type: 'handler-end'; step: number; tool: string; ok: boolean; output?: unknown; error?: string }
  | { type: 'crash'; step: number; atWrite: number }
  | { type: 'run-end'; step: number; chatId?: string; status?: string; error?: string; errorCode?: string; lastAnswer?: string }

export interface StepResult {
  step: number
  chatId?: string
  status?: string
  error?: string
  errorCode?: string
  lastAnswer?: string
  messages: { role: string; content: string }[]
  chatsBefore: Doc[]
}

export interface RecordedRun {
  scenario: Scenario
  users: string[]
  events: RunEvent[]
  results: StepResult[]
  finalDb: Snapshot
}

export function normalize(val: unknown): unknown {
  const idMap = new Map<string, string>()
  const timeMap = new Map<string, string>()
  let nextId = 0
  let nextTime = 0

  const ISO_REGEX = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g
  const HEX24_REGEX = /\b[0-9a-fA-F]{24}\b/g

  function isObjectId(val: any): boolean {
    if (!val || typeof val !== 'object') return false
    if (val._bsontype === 'ObjectId') return true
    if (val.constructor && val.constructor.name === 'ObjectId') return true
    if (typeof val.toHexString === 'function') return true
    return false
  }

  function normalizeString(str: string): string {
    let result = str.replace(ISO_REGEX, () => {
      return '<time:0>'
    })

    result = result.replace(HEX24_REGEX, (match) => {
      const key = match.toLowerCase()
      let placeholder = idMap.get(key)
      if (!placeholder) {
        placeholder = `<id:${nextId++}>`
        idMap.set(key, placeholder)
      }
      return placeholder
    })

    return result
  }

  function walk(val: any, keyName?: string): any {
    if (val === null || val === undefined) {
      return val
    }

    if (keyName === 'durationMs' && typeof val === 'number') {
      return 0
    }

    if (isObjectId(val)) {
      const hex = val.toString().toLowerCase()
      let placeholder = idMap.get(hex)
      if (!placeholder) {
        placeholder = `<id:${nextId++}>`
        idMap.set(hex, placeholder)
      }
      return placeholder
    }

    if (val instanceof Date) {
      return '<time:0>'
    }

    if (typeof val === 'string') {
      return normalizeString(val)
    }

    if (typeof val === 'number' || typeof val === 'boolean') {
      return val
    }

    if (Array.isArray(val)) {
      return val.map((item) => walk(item))
    }

    if (typeof val === 'object') {
      const out: Record<string, any> = {}
      const isTopLevelRun =
        keyName === undefined &&
        'scenario' in val &&
        'users' in val &&
        'events' in val &&
        'results' in val &&
        'finalDb' in val

      const keys = isTopLevelRun
        ? ['scenario', 'users', 'events', 'results', 'finalDb']
        : Object.keys(val).sort()

      for (const k of keys) {
        if (k in val) {
          out[k] = walk(val[k], k)
        }
      }
      return out
    }

    return val
  }

  return walk(val)
}
