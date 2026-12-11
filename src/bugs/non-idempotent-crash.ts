import type { Harness, RunContext } from 'openloops/core'
import { MiniLoop } from './mini-loop.js'

export class NonIdempotentCrashLoop extends MiniLoop {
  override get name() {
    return 'non-idempotent-crash'
  }

  override async executeApproved(ctx: RunContext, harness: Harness): Promise<void> {
    const task = ctx.task
    if (task) {
      // The effect is executed BEFORE the action is persisted as completed:
      // the durable record still says "pending" until the post-node flush,
      // so a crash right after tool.run() + a client re-send of "yes" sees an
      // unexecuted pending action and runs the destructive tool a SECOND time.
      // (Approval is only in memory here too — it is flushed in the same
      // post-node write as completion — so the resumed node must key off the
      // durable "pending" intent rather than re-checking `approved`, which is
      // exactly the non-idempotent flaw: the effect is not recorded before
      // the crash, and the re-send repeats it.)
      const pendingActions = task.actions.filter((a) => a.status === 'pending')
      for (const action of pendingActions) {
        const tool = ctx.tools.find((t) => t.name === action.name)
        if (tool) {
          await tool.run({ ...action.args, ...ctx.baseParams })
          action.markCompleted({ output: 'done' })
        }
      }
    }
    harness.setNextNode(this.nodes.decide)
  }
}
