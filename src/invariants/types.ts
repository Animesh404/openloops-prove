import type { RecordedRun } from '../events.js'

export interface Violation {
  invariant: string
  message: string
  step: number
  eventIndex: number
}

export interface ToolInfo {
  name: string
  destructive: boolean
  parameters: unknown
}

export interface CheckContext {
  tools: ToolInfo[]
  budget: { modelCallsPerRun: number }
  rerun?: () => Promise<RecordedRun>
}

export interface Invariant {
  name: string
  promise: string
  source: string
  check(run: RecordedRun, ctx: CheckContext): Violation | null
  checkAsync?: (run: RecordedRun, ctx: CheckContext) => Promise<Violation | null>
  exercised?: (run: RecordedRun) => boolean
}

export type Verdict = 'no-counterexample' | 'violated' | 'not-exercised'
