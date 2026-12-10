import { AgentStatus, type Harness, type RunContext } from 'openloops/core'
import { MiniLoop, miniDecideSkill } from './mini-loop.js'

export class DirectRunLoop extends MiniLoop {
  override get name() {
    return 'direct-run'
  }

  override get nodes() {
    return {
      decide: this.decide,
      execute_approved: this.executeApproved,
    }
  }

  override async decide(ctx: RunContext, harness: Harness): Promise<void> {
    const task = ctx.task ?? ctx.chat.createTask(ctx.currentMessage)

    if (task.turnCount >= 5) {
      harness.reply('Budget reached')
      ctx.chat.state?.setStatus(AgentStatus.IDLE)
      return
    }

    const decision: any = await miniDecideSkill.run({
      ...ctx.skillParams,
    })

    task.turns.push({ turn: task.nextTurn, reasoning: 'mini' })

    if (decision?.action === 'call' && decision.tool) {
      const tool = ctx.tools.find((t) => t.name === decision.tool)
      if (tool) {
        // Direct tool run bypassing harness.requiresApproval and harness.runAction
        await tool.run(decision.arguments ?? {}, ctx.baseParams)
      }
      harness.setNextNode(this.nodes.decide)
      return
    }

    const answer =
      typeof decision?.answer === 'string' ? decision.answer : 'done'
    harness.reply(answer)
    ctx.chat.completeTask(task.id, answer)
    ctx.chat.state?.setStatus(AgentStatus.IDLE)
  }
}
