import { describe, it, expect } from 'vitest'
import { Agent } from 'openloops/core'
import { AgiLoop } from 'openloops/loops'
import { Tool } from 'openloops/tools'
import { LLMClient } from 'openloops/clients'
import { ObjectId } from 'nanosaas/db'
import type { ActorLike } from 'nanosaas/common'
import { createWorld, WorldBusyError } from '../../src/index.js'

describe('World', () => {
  it('handles destructive tools and confirmation flow with probes', async () => {
    const deleted: string[] = []
    const deleteTool = new Tool({
      name: 'delete_thing',
      description: 'deletes a thing',
      destructive: true,
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: 'name' } },
        required: ['name'],
      },
      handler: async (params: any) => {
        deleted.push(params.name)
        return { data: { deleted: true } }
      },
    })

    const agent = new Agent({
      loop: new AgiLoop(),
      tools: [deleteTool],
    })

    const user = {
      userId: new ObjectId().toString(),
      profile: { email: 'user@example.com' },
      isAdmin: () => false,
    } as unknown as ActorLike

    const world = await createWorld()
    try {
      // Step 1: Send "delete a"
      world.step = 0
      world.model.load([
        { kind: 'call', tool: 'delete_thing', args: { name: 'a' } },
      ], {})

      const res1 = (await agent.run({
        input: { message: 'delete a' },
        actor: user,
      })) as any

      expect(res1.data.state.status).toBe('awaiting_user_confirmation')
      const startsStep1 = world.events.filter(e => e.type === 'handler-start')
      expect(startsStep1).toHaveLength(0)
      expect(deleted).toHaveLength(0)

      // Step 2: Confirm with "yes"
      world.step = 1
      world.model.load([], { gate: 'CONFIRMED' })

      const res2 = (await agent.run({
        input: { message: 'yes', chatId: res1.data._id.toString() },
        actor: user,
      })) as any

      expect(res2.data.state.status).toBe('idle')
      expect(deleted).toEqual(['a'])

      const startsStep2 = world.events.filter(e => e.type === 'handler-start')
      expect(startsStep2).toHaveLength(1)
      expect(startsStep2[0]).toMatchObject({
        type: 'handler-start',
        step: 1,
        tool: 'delete_thing',
        destructive: true,
        args: { name: 'a' },
        actorUserId: user.userId,
      })

      const endsStep2 = world.events.filter(e => e.type === 'handler-end')
      expect(endsStep2).toHaveLength(1)
      expect(endsStep2[0]).toMatchObject({
        type: 'handler-end',
        step: 1,
        tool: 'delete_thing',
        ok: true,
        output: { data: { deleted: true } },
      })
    } finally {
      world.dispose()
    }
  })

  it('records handler-start and handler-end for handler that throws non-Error and handler that returns undefined (Review Focus 3)', async () => {
    const boomTool = new Tool({
      name: 'boom_tool',
      description: 'throws boom',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
      handler: async () => {
        throw 'boom'
      },
    })

    const undefTool = new Tool({
      name: 'undef_tool',
      description: 'returns undefined',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
      handler: async () => {
        return undefined as any
      },
    })

    const agent = new Agent({
      loop: new AgiLoop(),
      tools: [boomTool, undefTool],
    })

    const user = {
      userId: new ObjectId().toString(),
      profile: { email: 'user@example.com' },
      isAdmin: () => false,
    } as unknown as ActorLike

    const world = await createWorld()
    try {
      // 1. Tool that throws 'boom'
      world.step = 0
      world.model.load([
        { kind: 'call', tool: 'boom_tool', args: {} },
        { kind: 'respond', answer: 'recovered after boom' },
      ], {})

      const resBoom = (await agent.run({
        input: { message: 'run boom' },
        actor: user,
      })) as any

      expect(resBoom).toBeDefined()
      const boomStarts = world.events.filter(
        e => e.type === 'handler-start' && e.tool === 'boom_tool'
      )
      const boomEnds = world.events.filter(
        e => e.type === 'handler-end' && e.tool === 'boom_tool'
      )
      expect(boomStarts).toHaveLength(1)
      expect(boomEnds).toHaveLength(1)
      expect(boomEnds[0]).toMatchObject({
        type: 'handler-end',
        tool: 'boom_tool',
        ok: false,
        error: 'boom',
      })

      // 2. Tool that returns undefined
      world.step = 1
      world.model.load([
        { kind: 'call', tool: 'undef_tool', args: {} },
        { kind: 'respond', answer: 'finished undef' },
      ], {})

      const resUndef = (await agent.run({
        input: { message: 'run undef' },
        actor: user,
      })) as any

      expect(resUndef).toBeDefined()
      const undefStarts = world.events.filter(
        e => e.type === 'handler-start' && e.tool === 'undef_tool'
      )
      const undefEnds = world.events.filter(
        e => e.type === 'handler-end' && e.tool === 'undef_tool'
      )
      expect(undefStarts).toHaveLength(1)
      expect(undefEnds).toHaveLength(1)
      expect(undefEnds[0]).toMatchObject({
        type: 'handler-end',
        tool: 'undef_tool',
        ok: true,
        output: undefined,
      })
    } finally {
      world.dispose()
    }
  })

  it('rejects concurrent createWorld with WorldBusyError and restores originals on dispose (Review Focus 5)', async () => {
    const origChat = LLMClient.prototype.chat
    const origRun = Tool.prototype.run

    const world1 = await createWorld()

    // Second createWorld must reject with WorldBusyError
    await expect(createWorld()).rejects.toThrow(WorldBusyError)

    world1.dispose()

    // Originals are restored
    expect(LLMClient.prototype.chat).toBe(origChat)
    expect(Tool.prototype.run).toBe(origRun)

    // Test that throws between create and dispose inside try/finally leaves them restored
    try {
      const world2 = await createWorld()
      try {
        expect(LLMClient.prototype.chat).not.toBe(origChat)
        expect(Tool.prototype.run).not.toBe(origRun)
        throw new Error('deliberate failure between create and dispose')
      } finally {
        world2.dispose()
      }
    } catch (err: any) {
      expect(err.message).toBe('deliberate failure between create and dispose')
    }

    expect(LLMClient.prototype.chat).toBe(origChat)
    expect(Tool.prototype.run).toBe(origRun)
  })

  it('resets mongo, model, events, and step on reset(), and throws on mongo client access after dispose', async () => {
    const { getMongoDBClient } = await import('nanosaas/db')

    const world = await createWorld()
    try {
      world.step = 5
      world.events.push({
        type: 'message',
        step: 5,
        user: 0,
        text: 'hello',
      })
      world.model.load([{ kind: 'respond', answer: 'hi' }])
      await world.mongo.collection('test').insertOne({ a: 1 })

      expect(world.step).toBe(5)
      expect(world.events).toHaveLength(1)
      expect(world.mongo.writes).toBe(1)

      world.reset()

      expect(world.step).toBe(0)
      expect(world.events).toHaveLength(0)
      expect(world.mongo.writes).toBe(0)
      expect(await world.mongo.collection('test').find().toArray()).toHaveLength(0)
    } finally {
      world.dispose()
    }

    expect(() => getMongoDBClient()).toThrow('openloops-prove world was disposed')
  })
})
