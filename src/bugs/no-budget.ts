import {
  AgentLoop,
  AgentStatus,
  type Harness,
  type RunContext,
} from 'openloops/core'
import { miniDecideSkill } from './mini-loop.js'

export class NoBudgetLoop extends AgentLoop {
  get initialNode() {
    return this.nodes.decide
  }

  get nodes() {
    return {
      decide: this.decide,
    }
  }

  get name() {
    return 'no-budget'
  }

  get version() {
    return '1.0.0'
  }

  get author() {
    return { name: 'Prove Test', email: 'test@example.com' }
  }

  async decide(ctx: RunContext, harness: Harness): Promise<void> {
    const task = ctx.task ?? ctx.chat.createTask(ctx.currentMessage)

    const firstDecision: any = await miniDecideSkill.run({
      ...ctx.skillParams,
    })

    if (firstDecision?.action === 'call') {
      // BUG: Continues calling mini_decide in a loop without enforcing budget,
      // capping at 35 so it cleanly exceeds modelCallsPerRun (30) without hanging.
      let calls = 1
      while (calls < 35) {
        calls++
        await miniDecideSkill.run({
          ...ctx.skillParams,
        })
      }
    }

    harness.reply('done')
    ctx.chat.completeTask(task.id, 'done')
    ctx.chat.state?.setStatus(AgentStatus.IDLE)
  }
}
