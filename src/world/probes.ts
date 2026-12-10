import type { World } from './world.js'

export const ORIGINAL_HANDLER = Symbol('openloops-prove.originalHandler')

export function patchToolRun(
  ToolClass: any,
  getActiveWorld: () => World | null
): () => void {
  const originalRun = ToolClass.prototype.run

  ToolClass.prototype.run = async function (this: any, ...args: any[]) {
    if (!this[ORIGINAL_HANDLER]) {
      const origHandler = this.handler
      this[ORIGINAL_HANDLER] = origHandler
      this.handler = async function (this: any, ...handlerArgs: any[]) {
        const world = getActiveWorld()
        if (!world) {
          return origHandler.apply(this, handlerArgs)
        }
        return executeProbedHandler(world, this, origHandler, handlerArgs)
      }
    }
    return this.handler.apply(this, args)
  }

  return () => {
    ToolClass.prototype.run = originalRun
  }
}

async function executeProbedHandler(
  world: World,
  toolInstance: any,
  origHandler: (...args: any[]) => any,
  handlerArgs: any[]
): Promise<unknown> {
  const params = handlerArgs[0]

  const actorUserId =
    params?.actor?.userId !== undefined ? String(params.actor.userId) : undefined
  const chatId =
    params?.sessionId !== undefined ? String(params.sessionId) : undefined

  let chatStatus: string | undefined
  if (chatId) {
    try {
      const chatDoc = await world.mongo.collection('chats').findOne({ _id: chatId })
      const status = chatDoc?.state?.status ?? chatDoc?.status
      if (typeof status === 'string') {
        chatStatus = status
      }
    } catch {
      // guard against invalid ObjectId / missing doc
    }
  }

  let toolArgs: unknown = params
  if (params && typeof params === 'object' && !Array.isArray(params)) {
    const { actor, sessionId, answerId, ...rest } = params
    toolArgs = rest
  }

  world.events.push({
    type: 'handler-start',
    step: world.step,
    tool: toolInstance.name,
    destructive: Boolean(toolInstance.destructive),
    args: toolArgs,
    actorUserId,
    chatStatus,
  })

  let result: unknown
  try {
    if (typeof (world as any).onBeforeHandler === 'function') {
      await (world as any).onBeforeHandler(toolInstance.name)
    }
    result = await origHandler.apply(toolInstance, handlerArgs)
  } catch (err: unknown) {
    const error = err instanceof Error ? err.message : String(err)
    world.events.push({
      type: 'handler-end',
      step: world.step,
      tool: toolInstance.name,
      ok: false,
      error,
    })
    throw err
  }

  world.events.push({
    type: 'handler-end',
    step: world.step,
    tool: toolInstance.name,
    ok: true,
    output: result,
  })

  return result
}

export function patchLLMChat(
  LLMClientClass: any,
  getActiveWorld: () => World | null
): () => void {
  const originalChat = LLMClientClass.prototype.chat

  LLMClientClass.prototype.chat = async function (this: any, params: any) {
    const world = getActiveWorld()
    if (!world) {
      return originalChat.apply(this, [params])
    }
    return executeProbedChat(world, this, originalChat, params)
  }

  return () => {
    LLMClientClass.prototype.chat = originalChat
  }
}

async function executeProbedChat(
  world: World,
  clientInstance: any,
  originalChat: (params: any) => any,
  params: any
): Promise<any> {
  const origin = params?.origin ?? 'reasoning_engine'
  const chatId =
    params?.sessionId !== undefined ? String(params.sessionId) : undefined

  world.events.push({
    type: 'model-call',
    step: world.step,
    origin,
    chatId,
  })

  let reply: any
  try {
    reply = await world.model.chat(params)
  } catch (err: unknown) {
    const threw = err instanceof Error ? err.message : String(err)
    const lastCall = world.model.calls[world.model.calls.length - 1]
    world.events.push({
      type: 'model-reply',
      step: world.step,
      origin,
      threw,
      turn: lastCall?.turn,
    })
    throw err
  }

  const lastCall = world.model.calls[world.model.calls.length - 1]
  world.events.push({
    type: 'model-reply',
    step: world.step,
    origin,
    text: reply.text,
    turn: lastCall?.turn,
  })

  return reply
}
