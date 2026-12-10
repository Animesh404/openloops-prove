import type { ProveConfig } from 'openloops-prove'
import { createSupportAgent } from './agent.js'

const config: ProveConfig = {
  agent: () => createSupportAgent(),
  runs: 1000,
}

export default config
