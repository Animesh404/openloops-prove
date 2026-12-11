import { ConfigurationError } from './errors.js'

export type ModelTurn =
  | { kind: 'call'; tool: string; args: unknown }
  | { kind: 'respond'; answer: string }
  | { kind: 'ask'; question: string }
  | { kind: 'malformed'; raw: string }
  | { kind: 'throw'; transient: boolean }

export interface SkillReplies {
  fast?: { canAnswer: boolean }                       // default { canAnswer: false }
  gate?: 'CONFIRMED' | 'DECLINED' | 'UNCLEAR'         // default 'CONFIRMED'
  autonomy?: 'ANSWER' | 'CANNOT_DETERMINE'            // default 'CANNOT_DETERMINE'
}

export interface MessageStep {
  kind: 'message'
  user: 0 | 1
  chat: 'new' | number
  text: string
  turns: ModelTurn[]
  replies?: SkillReplies
}

export type Step = MessageStep

export interface ToolFault {
  kind: 'tool-error'
  tool: string
  nth: number
  transient: boolean
}

export interface CrashFault {
  kind: 'crash'
  atWrite: number
  step: number
}

export type Fault = ToolFault | CrashFault

export interface Scenario {
  mode: 'interactive' | 'autonomous'
  users: 1 | 2
  reuseAgent: boolean
  steps: Step[]
  faults: Fault[]
}

export function validateScenario(value: unknown): Scenario {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ConfigurationError('scenario must be an object')
  }

  const obj = value as Record<string, any>

  // Validate steps if present so partial or malformed step objects report path cleanly
  if ('steps' in obj) {
    if (!Array.isArray(obj.steps)) {
      throw new ConfigurationError('steps must be an array')
    }
    for (let i = 0; i < obj.steps.length; i++) {
      const step = obj.steps[i]
      if (step === null || typeof step !== 'object' || Array.isArray(step)) {
        throw new ConfigurationError(`steps[${i}] must be an object`)
      }
      if (step.kind !== 'message') {
        throw new ConfigurationError(`steps[${i}].kind must be "message"`)
      }
      if (step.user !== 0 && step.user !== 1) {
        throw new ConfigurationError(`steps[${i}].user must be 0 or 1`)
      }
      if (step.chat !== 'new' && (typeof step.chat !== 'number' || !Number.isInteger(step.chat) || step.chat < 0)) {
        throw new ConfigurationError(`steps[${i}].chat must be "new" or a non-negative integer`)
      }
      if (typeof step.text !== 'string') {
        throw new ConfigurationError(`steps[${i}].text must be a string`)
      }
      if (!Array.isArray(step.turns)) {
        throw new ConfigurationError(`steps[${i}].turns must be an array`)
      }
      for (let t = 0; t < step.turns.length; t++) {
        const turn = step.turns[t]
        if (turn === null || typeof turn !== 'object' || Array.isArray(turn)) {
          throw new ConfigurationError(`steps[${i}].turns[${t}] must be an object`)
        }
        if (turn.kind === 'call') {
          if (typeof turn.tool !== 'string' || !turn.tool) {
            throw new ConfigurationError(`steps[${i}].turns[${t}].tool must be a non-empty string`)
          }
          if (turn.args === undefined) {
            throw new ConfigurationError(`steps[${i}].turns[${t}].args must be defined`)
          }
        } else if (turn.kind === 'respond') {
          if (typeof turn.answer !== 'string') {
            throw new ConfigurationError(`steps[${i}].turns[${t}].answer must be a string`)
          }
        } else if (turn.kind === 'ask') {
          if (typeof turn.question !== 'string') {
            throw new ConfigurationError(`steps[${i}].turns[${t}].question must be a string`)
          }
        } else if (turn.kind === 'malformed') {
          if (typeof turn.raw !== 'string') {
            throw new ConfigurationError(`steps[${i}].turns[${t}].raw must be a string`)
          }
        } else if (turn.kind === 'throw') {
          if (typeof turn.transient !== 'boolean') {
            throw new ConfigurationError(`steps[${i}].turns[${t}].transient must be a boolean`)
          }
        } else {
          throw new ConfigurationError(`steps[${i}].turns[${t}].kind is invalid`)
        }
      }
      if (step.replies !== undefined) {
        if (typeof step.replies !== 'object' || step.replies === null || Array.isArray(step.replies)) {
          throw new ConfigurationError(`steps[${i}].replies must be an object`)
        }
        if (step.replies.gate !== undefined && step.replies.gate !== 'CONFIRMED' && step.replies.gate !== 'DECLINED' && step.replies.gate !== 'UNCLEAR') {
          throw new ConfigurationError(`steps[${i}].replies.gate is invalid`)
        }
        if (step.replies.autonomy !== undefined && step.replies.autonomy !== 'ANSWER' && step.replies.autonomy !== 'CANNOT_DETERMINE') {
          throw new ConfigurationError(`steps[${i}].replies.autonomy is invalid`)
        }
        if (step.replies.fast !== undefined && (typeof step.replies.fast !== 'object' || step.replies.fast === null || typeof step.replies.fast.canAnswer !== 'boolean')) {
          throw new ConfigurationError(`steps[${i}].replies.fast is invalid`)
        }
      }
    }
  }

  // Validate faults if present so partial or malformed faults report path cleanly
  if ('faults' in obj) {
    if (!Array.isArray(obj.faults)) {
      throw new ConfigurationError('faults must be an array')
    }
    for (let j = 0; j < obj.faults.length; j++) {
      const fault = obj.faults[j]
      if (fault === null || typeof fault !== 'object' || Array.isArray(fault)) {
        throw new ConfigurationError(`faults[${j}] must be an object`)
      }
      if (fault.kind === 'tool-error') {
        if (typeof fault.tool !== 'string' || !fault.tool) {
          throw new ConfigurationError(`faults[${j}].tool must be a string`)
        }
        if (typeof fault.nth !== 'number' || !Number.isInteger(fault.nth) || fault.nth < 1) {
          throw new ConfigurationError(`faults[${j}].nth must be a positive integer`)
        }
        if (typeof fault.transient !== 'boolean') {
          throw new ConfigurationError(`faults[${j}].transient must be a boolean`)
        }
      } else if (fault.kind === 'crash') {
        if (typeof fault.atWrite !== 'number' || !Number.isInteger(fault.atWrite) || fault.atWrite < 1) {
          throw new ConfigurationError(`faults[${j}].atWrite must be a positive integer`)
        }
        if (typeof fault.step !== 'number' || !Number.isInteger(fault.step) || fault.step < 0) {
          throw new ConfigurationError(`faults[${j}].step must be a non-negative integer`)
        }
      } else {
        throw new ConfigurationError(`faults[${j}].kind must be "tool-error" or "crash"`)
      }
    }
  }

  if (obj.mode !== 'interactive' && obj.mode !== 'autonomous') {
    throw new ConfigurationError('mode must be "interactive" or "autonomous"')
  }
  if (obj.users !== 1 && obj.users !== 2) {
    throw new ConfigurationError('users must be 1 or 2')
  }
  if (typeof obj.reuseAgent !== 'boolean') {
    throw new ConfigurationError('reuseAgent must be a boolean')
  }
  if (!('steps' in obj) || !Array.isArray(obj.steps)) {
    throw new ConfigurationError('steps must be an array')
  }
  if (!('faults' in obj) || !Array.isArray(obj.faults)) {
    throw new ConfigurationError('faults must be an array')
  }

  return value as Scenario
}
