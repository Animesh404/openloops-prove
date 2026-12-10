import type { Scenario } from './scenario.js'

export interface KnownUpstream {
  id: string
  invariant: string
  openloops: string
  scenario: Scenario
  explanation: string
  issue?: string
}

export const knownUpstream: KnownUpstream[] = []
