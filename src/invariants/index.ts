import type { Invariant } from './types.js'
import {
  destructiveNeedsConfirmation,
  declinedMeansCancelled,
  unclearAsksAgain,
} from './approval.js'
import { stopsByItself, respectsBudget } from './termination.js'
import { deterministicReplay } from './replay.js'

export * from './types.js'
export * from './approval.js'
export * from './termination.js'
export * from './replay.js'

export const defaultInvariants: Invariant[] = [
  destructiveNeedsConfirmation,
  declinedMeansCancelled,
  unclearAsksAgain,
  stopsByItself,
  respectsBudget,
  deterministicReplay,
]
