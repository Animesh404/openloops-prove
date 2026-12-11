import type { Invariant } from './types.js'
import {
  destructiveNeedsConfirmation,
  declinedMeansCancelled,
  unclearAsksAgain,
} from './approval.js'
import { stopsByItself, respectsBudget } from './termination.js'
import { deterministicReplay } from './replay.js'
import {
  noInventedIds,
  unknownToolNeverRuns,
  noRepeatAfterFailure,
} from './grounding.js'
import { tenantIsolation, scopedToolParams } from './tenancy.js'

export * from './types.js'
export * from './approval.js'
export * from './termination.js'
export * from './replay.js'
export * from './grounding.js'
export * from './tenancy.js'
export * from './persistence.js'

export const defaultInvariants: Invariant[] = [
  declinedMeansCancelled,
  unclearAsksAgain,
  destructiveNeedsConfirmation,
  stopsByItself,
  respectsBudget,
  deterministicReplay,
  noInventedIds,
  unknownToolNeverRuns,
  noRepeatAfterFailure,
  tenantIsolation,
  scopedToolParams,
]
