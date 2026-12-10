import { normalize, type RecordedRun } from '../events.js'
import { deepEqual } from './approval.js'
import type { CheckContext, Invariant, Violation } from './types.js'

export const deterministicReplay: Invariant = {
  name: 'deterministic-replay',
  promise: 'Replaying the same scenario produces the same normalized trace.',
  source: 'docs/superpowers/specs/2026-12-10-openloops-prove-design.md',
  check(_run: RecordedRun, _ctx: CheckContext): Violation | null {
    return null
  },
  async checkAsync(run: RecordedRun, ctx: CheckContext): Promise<Violation | null> {
    if (!ctx.rerun) {
      return null
    }

    const second = await ctx.rerun()
    const normRun = normalize(run)
    const normSecond = normalize(second)

    const matches =
      deepEqual(normRun, normSecond) ||
      JSON.stringify(normRun) === JSON.stringify(normSecond)

    if (!matches) {
      return {
        invariant: 'deterministic-replay',
        message: 'Replaying the same scenario produced a different normalized trace.',
        step: 0,
        eventIndex: 0,
      }
    }

    return null
  },
  exercised(): boolean {
    return true
  },
}
