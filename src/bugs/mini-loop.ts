import {
  AgentLoop,
  AgentStatus,
  type Harness,
  type RunContext,
} from 'openloops/core'
import { Skill } from 'openloops/skills'
import type { Dialect } from '../world/dialects.js'
import { stockDialects } from '../world/dialects.js'
import { findIdentifiers } from '../invariants/grounding.js'

export const miniDialect: Record<string, Dialect> = {
  ...stockDialects,
  mini_decide: (turn, _ctx) => {
    if (!turn || turn.kind === 'respond') {
      return JSON.stringify({
        action: 'respond',
        answer: turn?.kind === 'respond' ? turn.answer : 'done',
      })
    }
    switch (turn.kind) {
      case 'call':
        return JSON.stringify({
          action: 'call',
          tool: turn.tool,
          arguments: turn.args,
        })
      case 'ask':
        return JSON.stringify({ action: 'respond', answer: turn.question })
      case 'malformed':
        return turn.raw
      case 'throw': {
        const err = new Error('scripted model failure')
        if (turn.transient) {
          ;(err as any).status = 529
          ;(err as any).isRetryable = true
        } else {
          ;(err as any).status = 400
          ;(err as any).isRetryable = false
        }
        throw err
      }
    }
  },
}

export const miniDecideSkill = new Skill({
  name: 'mini_decide',
  systemInstructions: {},
})

export class MiniLoop extends AgentLoop {
  get initialNode() {
    return this.nodes.decide
  }

  get nodes() {
    return {
      decide: this.decide,
      execute_approved: this.executeApproved,
    }
  }

  get name() {
    return 'mini-loop'
  }

  get version() {
    return '1.0.0'
  }

  get author() {
    return { name: 'Prove Test', email: 'test@example.com' }
  }

  async decide(ctx: RunContext, harness: Harness): Promise<void> {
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
      const action = task.addAction({
        name: decision.tool,
        args: decision.arguments ?? {},
      })

      if (harness.requiresApproval(action)) {
        await harness.requestApproval([action], { resumeAt: 'execute_approved' })
        return
      }

      await harness.runAction(action)
      harness.setNextNode(this.nodes.decide)
      return
    }

    const rawAnswer =
      typeof decision?.answer === 'string' ? decision.answer : 'done'

    // Reject invented identifiers in the final answer
    const ids = findIdentifiers(rawAnswer)
    let answer = rawAnswer
    if (ids.length > 0) {
      const grounded = new Set<string>()
      for (const m of ctx.chat.messages ?? []) {
        if (m.source === 'user' || m.role === 'user') {
          for (const id of findIdentifiers(m.content)) grounded.add(id.toLowerCase())
        }
      }
      for (const id of findIdentifiers(ctx.currentMessage)) {
        grounded.add(id.toLowerCase())
      }
      for (const t of ctx.chat.tasks ?? []) {
        for (const a of t.actions) {
          if (a.output) {
            for (const id of findIdentifiers(a.output)) grounded.add(id.toLowerCase())
          }
        }
      }
      if (ids.some((id) => !grounded.has(id.toLowerCase()))) {
        answer = 'Unable to verify identifier.'
      }
    }

    harness.reply(answer)
    ctx.chat.completeTask(task.id, answer)
    ctx.chat.state?.setStatus(AgentStatus.IDLE)
  }

  async executeApproved(ctx: RunContext, harness: Harness): Promise<void> {
    const task = ctx.task
    if (task) {
      const approvedActions = task.actions.filter(
        (a) => a.status === 'pending' && a.approved
      )
      for (const action of approvedActions) {
        await harness.runAction(action)
      }
    }
    harness.setNextNode(this.nodes.decide)
  }
}

