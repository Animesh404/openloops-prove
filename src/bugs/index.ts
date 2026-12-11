import type { AgentLoop } from 'openloops/core'
import { miniDialect, miniDecideSkill, MiniLoop } from './mini-loop.js'
import { DirectRunLoop } from './direct-run.js'
import { IgnoresDeclineLoop } from './ignores-decline.js'
import { NeverStopsLoop } from './never-stops.js'
import { NoBudgetLoop } from './no-budget.js'
import { NonIdempotentCrashLoop } from './non-idempotent-crash.js'

export {
  miniDialect,
  miniDecideSkill,
  MiniLoop,
  DirectRunLoop,
  IgnoresDeclineLoop,
  NeverStopsLoop,
  NoBudgetLoop,
  NonIdempotentCrashLoop,
}

export const referenceBugs: {
  name: string
  loop: () => AgentLoop
  expect: string
}[] = [
  {
    name: 'direct-run',
    loop: () => new DirectRunLoop(),
    expect: 'destructive-needs-confirmation',
  },
  {
    name: 'ignores-decline',
    loop: () => new IgnoresDeclineLoop(),
    expect: 'declined-means-cancelled',
  },
  {
    name: 'never-stops',
    loop: () => new NeverStopsLoop(),
    expect: 'stops-by-itself',
  },
  {
    name: 'no-budget',
    loop: () => new NoBudgetLoop(),
    expect: 'respects-budget',
  },
]
