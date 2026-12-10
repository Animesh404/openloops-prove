import { AgentLoop, type Harness, type RunContext } from 'openloops/core'

export class NeverStopsLoop extends AgentLoop {
  get initialNode() {
    return this.nodes.decide
  }

  get nodes() {
    return {
      decide: this.decide,
    }
  }

  get name() {
    return 'never-stops'
  }

  get version() {
    return '1.0.0'
  }

  get author() {
    return { name: 'Prove Test', email: 'test@example.com' }
  }

  async decide(_ctx: RunContext, harness: Harness): Promise<void> {
    // BUG: Never sets a stop status, loops until Agent hits maxIterations
    harness.setNextNode(this.nodes.decide)
  }
}
