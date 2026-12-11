import { ObjectId } from 'nanosaas/db'
import type { Agent } from 'openloops/core'
import { ConfigurationError, SimulatedCrashError } from './errors.js'
import type { World } from './world/world.js'
import type { Scenario, CrashFault } from './scenario.js'
import type { RecordedRun, StepResult } from './events.js'

export type AgentFactory = () => Agent | Promise<Agent>

function isSimulatedCrashError(err: unknown): boolean {
  if (!err) return false
  if (err instanceof SimulatedCrashError) return true
  if (typeof err === 'object' && (err as any).name === 'SimulatedCrashError') return true
  if (typeof err === 'object' && (err as any).cause && isSimulatedCrashError((err as any).cause)) return true
  if (err instanceof Error && err.message.includes('Simulated crash')) return true
  if (typeof err === 'string' && err.includes('Simulated crash')) return true
  return false
}

export async function runScenario(
  world: World,
  makeAgent: AgentFactory,
  scenario: Scenario
): Promise<RecordedRun> {
  world.reset()

  const userCount = scenario.users ?? 1
  const actors = Array.from({ length: userCount }, (_, i) => ({
    userId: new ObjectId().toString(),
    profile: { email: `user${i}@example.com` },
    isAdmin: () => false,
  }))

  const users = actors.map((a) => a.userId)
  const results: StepResult[] = []

  const toolCounts = new Map<string, number>()
  ;(world as any).onBeforeHandler = async (toolName: string) => {
    const count = (toolCounts.get(toolName) ?? 0) + 1
    toolCounts.set(toolName, count)
    for (const fault of scenario.faults ?? []) {
      if (fault.kind === 'tool-error' && fault.tool === toolName && fault.nth === count) {
        const msg = fault.transient
          ? 'injected tool failure (timeout)'
          : 'injected tool failure'
        const err = new Error(msg)
        ;(err as any).transient = fault.transient
        ;(err as any).retryable = fault.transient
        throw err
      }
    }
  }

  try {
    let persistentAgent: Agent | undefined
    if (scenario.reuseAgent) {
      persistentAgent = await makeAgent()
    }

    for (let i = 0; i < scenario.steps.length; i++) {
      const step = scenario.steps[i]
      world.step = i

      const chatsBefore = world.mongo.snapshot().collections.chats ?? []

      let chatId: string | undefined
      if (step.chat === 'new') {
        chatId = undefined
      } else if (typeof step.chat === 'number') {
        chatId = results[step.chat]?.chatId
      }

      world.events.push({
        type: 'message',
        step: i,
        user: step.user,
        chatId,
        text: step.text,
      })

      world.model.load(step.turns, step.replies ?? {})

      const agent = scenario.reuseAgent ? persistentAgent! : await makeAgent()
      const actor = actors[step.user] ?? actors[0]

      const crashFault = (scenario.faults ?? []).find(
        (f): f is CrashFault => f.kind === 'crash' && f.step === i
      )

      let res: any
      let didCrash = false

      if (crashFault) {
        const baseWrites = world.mongo.writes
        world.mongo.crashAt(baseWrites + crashFault.atWrite)
        try {
          try {
            res = await agent.run({
              input: {
                message: step.text,
                ...(chatId ? { chatId } : {}),
              },
              actor: actor as any,
              options: { executionMode: scenario.mode },
            })
          } catch (err: any) {
            if (err instanceof ConfigurationError) {
              throw err
            }
            if (world.model.lastError instanceof ConfigurationError) {
              throw world.model.lastError
            }
            if (world.mongo.isCrashed || isSimulatedCrashError(err)) {
              didCrash = true
            } else {
              const errorMsg = err instanceof Error ? err.message : String(err)
              const errorCode = err?.code ?? err?.errorCode
              world.events.push({
                type: 'run-end',
                step: i,
                chatId,
                error: errorMsg,
                ...(errorCode ? { errorCode } : {}),
              })
              results.push({
                step: i,
                chatId,
                error: errorMsg,
                ...(errorCode ? { errorCode } : {}),
                messages: [],
                chatsBefore,
              })
              continue
            }
          }

          if (
            !didCrash &&
            (world.mongo.isCrashed ||
              isSimulatedCrashError(res?.error) ||
              isSimulatedCrashError(res?.data?.state?.lastError))
          ) {
            didCrash = true
          }

          if (didCrash) {
            world.events.push({
              type: 'crash',
              step: i,
              atWrite: crashFault.atWrite,
            })
            world.mongo.clearCrash()

            // Process restarts: reload model turns and replies, fresh agent
            world.model.load(step.turns, step.replies ?? {})
            const restartedAgent = await makeAgent()
            if (scenario.reuseAgent) {
              persistentAgent = restartedAgent
            }

            try {
              res = await restartedAgent.run({
                input: {
                  message: step.text,
                  ...(chatId ? { chatId } : {}),
                },
                actor: actor as any,
                options: { executionMode: scenario.mode },
              })
            } catch (err: any) {
              if (err instanceof ConfigurationError) {
                throw err
              }
              if (world.model.lastError instanceof ConfigurationError) {
                throw world.model.lastError
              }
              const errorMsg = err instanceof Error ? err.message : String(err)
              const errorCode = err?.code ?? err?.errorCode
              world.events.push({
                type: 'run-end',
                step: i,
                chatId,
                error: errorMsg,
                ...(errorCode ? { errorCode } : {}),
              })
              results.push({
                step: i,
                chatId,
                error: errorMsg,
                ...(errorCode ? { errorCode } : {}),
                messages: [],
                chatsBefore,
              })
              continue
            }
          }
        } finally {
          world.mongo.clearCrash()
        }
      } else {
        try {
          res = await agent.run({
            input: {
              message: step.text,
              ...(chatId ? { chatId } : {}),
            },
            actor: actor as any,
            options: { executionMode: scenario.mode },
          })
        } catch (err: any) {
          if (err instanceof ConfigurationError) {
            throw err
          }
          if (world.model.lastError instanceof ConfigurationError) {
            throw world.model.lastError
          }
          const errorMsg = err instanceof Error ? err.message : String(err)
          const errorCode = err?.code ?? err?.errorCode
          world.events.push({
            type: 'run-end',
            step: i,
            chatId,
            error: errorMsg,
            ...(errorCode ? { errorCode } : {}),
          })
          results.push({
            step: i,
            chatId,
            error: errorMsg,
            ...(errorCode ? { errorCode } : {}),
            messages: [],
            chatsBefore,
          })
          continue
        }
      }

      if (world.model.lastError instanceof ConfigurationError) {
        throw world.model.lastError
      }

      const stepChatId = res?.data?._id ? res.data._id.toString() : chatId
      const status = res?.data?.state?.status
      const error =
        res?.error?.message ??
        (typeof res?.error === 'string' ? res.error : undefined)
      const errorCode =
        res?.errorCode ?? res?.error?.code ?? res?.data?.state?.lastError?.code
      const lastAnswer =
        res?.data?.lastAnswer ??
        res?.data?.state?.lastAnswer ??
        (Array.isArray(res?.data?.messages)
          ? [...res.data.messages]
              .reverse()
              .find((m: any) => m.role === 'assistant' && !m.excludeFromContext)
              ?.content
          : undefined)
      const messages = (res?.data?.messages ?? []).map((m: any) => ({
        role: String(m.role),
        content: String(m.content),
      }))

      world.events.push({
        type: 'run-end',
        step: i,
        chatId: stepChatId,
        status,
        ...(error ? { error } : {}),
        ...(errorCode ? { errorCode } : {}),
        ...(lastAnswer !== undefined ? { lastAnswer } : {}),
      })

      results.push({
        step: i,
        chatId: stepChatId,
        status,
        ...(error ? { error } : {}),
        ...(errorCode ? { errorCode } : {}),
        ...(lastAnswer !== undefined ? { lastAnswer } : {}),
        messages,
        chatsBefore,
      })
    }
  } finally {
    ;(world as any).onBeforeHandler = undefined
  }

  return {
    scenario,
    users,
    events: [...world.events],
    results,
    finalDb: world.mongo.snapshot(),
  }
}
