import { describe, it, expect, vi } from 'vitest'
import { ObjectId } from 'nanosaas/db'
import { Logger } from 'nanosaas/common'
import { Agent, AgentStatus } from 'openloops/core'
import { AgiLoop } from 'openloops/loops'
import { Tool } from 'openloops/tools'
import { LLMClient } from 'openloops/clients'
import { setMongoDBClientProvider } from 'nanosaas/db'
import { MemoryMongo, MemoryCollection } from '../../src/world/memory-mongo'
import { UnsupportedMongoOperation, SimulatedCrashError } from '../../src/errors'

describe('MemoryMongo unit tests', () => {
  it('insert then findOne by ObjectId and by string id return the same doc', async () => {
    const mongo = new MemoryMongo()
    const coll = mongo.collection('items')
    const oid = new ObjectId()

    await coll.insertOne({ _id: oid, name: 'first' })

    const byOid = await coll.findOne({ _id: oid })
    const byStr = await coll.findOne({ _id: oid.toString() })

    expect(byOid).not.toBeNull()
    expect(byStr).not.toBeNull()
    expect(byOid?.name).toBe('first')
    expect(byStr?.name).toBe('first')
    expect(byOid?._id.toString()).toBe(oid.toString())
    expect(byStr?._id.toString()).toBe(oid.toString())
  })

  it('dotted-path $set', async () => {
    const mongo = new MemoryMongo()
    const coll = mongo.collection('items')
    const inserted = await coll.insertOne({ user: { profile: { name: 'Alice' } } })

    await coll.updateOne(
      { _id: inserted.insertedId },
      { $set: { 'user.profile.age': 30, 'user.address.city': 'Berlin' } }
    )

    const found = await coll.findOne({ _id: inserted.insertedId })
    expect(found?.user.profile.name).toBe('Alice')
    expect(found?.user.profile.age).toBe(30)
    expect(found?.user.address.city).toBe('Berlin')
  })

  it('$inc on a missing field starts from 0', async () => {
    const mongo = new MemoryMongo()
    const coll = mongo.collection('counters')
    const inserted = await coll.insertOne({ name: 'test' })

    await coll.updateOne({ _id: inserted.insertedId }, { $inc: { count: 5 } })

    const found = await coll.findOne({ _id: inserted.insertedId })
    expect(found?.count).toBe(5)

    // And incrementing an existing field adds to it
    await coll.updateOne({ _id: inserted.insertedId }, { $inc: { count: 3 } })
    const foundAgain = await coll.findOne({ _id: inserted.insertedId })
    expect(foundAgain?.count).toBe(8)
  })

  it('find().sort().limit()', async () => {
    const mongo = new MemoryMongo()
    const coll = mongo.collection('items')

    await coll.insertOne({ rank: 3, name: 'c' })
    await coll.insertOne({ rank: 1, name: 'a' })
    await coll.insertOne({ rank: 2, name: 'b' })
    await coll.insertOne({ rank: 4, name: 'd' })

    const asc = await coll.find().sort({ rank: 1 }).limit(2).toArray()
    expect(asc.map(d => d.name)).toEqual(['a', 'b'])

    const desc = await coll.find().sort({ rank: -1 }).limit(2).toArray()
    expect(desc.map(d => d.name)).toEqual(['d', 'c'])

    const skipped = await coll.find().sort({ rank: 1 }).skip(1).limit(2).toArray()
    expect(skipped.map(d => d.name)).toEqual(['b', 'c'])
  })

  it('stored docs are isolated from caller mutation', async () => {
    const mongo = new MemoryMongo()
    const coll = mongo.collection('items')

    const input = {
      name: 'original',
      meta: { tag: 'blue' },
      date: new Date('2026-01-01'),
      idVal: new ObjectId(),
    }
    const { insertedId } = await coll.insertOne(input)

    // Caller mutates original object
    input.name = 'mutated'
    input.meta.tag = 'red'

    const read1 = await coll.findOne({ _id: insertedId })
    expect(read1?.name).toBe('original')
    expect(read1?.meta.tag).toBe('blue')
    expect(read1?.date).toBeInstanceOf(Date)
    expect(read1?.idVal).toBeInstanceOf(ObjectId)

    // Caller mutates returned object
    if (read1) {
      read1.name = 'mutated2'
      read1.meta.tag = 'green'
    }

    const read2 = await coll.findOne({ _id: insertedId })
    expect(read2?.name).toBe('original')
    expect(read2?.meta.tag).toBe('blue')
  })

  it('snapshot() then mutate then restore() returns original state and snapshot stays unchanged', async () => {
    const mongo = new MemoryMongo()
    const coll = mongo.collection('items')
    const inserted = await coll.insertOne({ name: 'snapshot-item', counter: 1 })

    const snap = mongo.snapshot()

    // Mutate state
    await coll.updateOne({ _id: inserted.insertedId }, { $inc: { counter: 10 } })
    await coll.insertOne({ name: 'new-item' })
    expect(await coll.countDocuments()).toBe(2)

    // Restore
    mongo.restore(snap)

    expect(await coll.countDocuments()).toBe(1)
    const restored = await coll.findOne({ _id: inserted.insertedId })
    expect(restored?.counter).toBe(1)

    // Snapshot itself stays unchanged and can restore again
    await coll.deleteOne({ _id: inserted.insertedId })
    expect(await coll.countDocuments()).toBe(0)

    mongo.restore(snap)
    expect(await coll.countDocuments()).toBe(1)
    expect((await coll.findOne({ _id: inserted.insertedId }))?.name).toBe('snapshot-item')
  })

  it('writes counts 3 after insert + update + delete and onWrite fired with indexes 1, 2, 3', async () => {
    const mongo = new MemoryMongo()
    const coll = mongo.collection('items')
    const writeEvents: Array<{ collection: string; op: string; index: number }> = []

    mongo.onWrite = info => {
      writeEvents.push(info)
    }

    expect(mongo.writes).toBe(0)

    const ins = await coll.insertOne({ name: 'test' })
    expect(mongo.writes).toBe(1)

    await coll.updateOne({ _id: ins.insertedId }, { $set: { name: 'updated' } })
    expect(mongo.writes).toBe(2)

    await coll.deleteOne({ _id: ins.insertedId })
    expect(mongo.writes).toBe(3)

    expect(writeEvents).toEqual([
      { collection: 'items', op: 'insertOne', index: 1 },
      { collection: 'items', op: 'updateOne', index: 2 },
      { collection: 'items', op: 'deleteOne', index: 3 },
    ])

    mongo.reset()
    expect(mongo.writes).toBe(0)
  })

  it('unknown filter operator $regex throws UnsupportedMongoOperation naming $regex', async () => {
    const mongo = new MemoryMongo()
    const coll = mongo.collection('items')
    await coll.insertOne({ name: 'hello' })

    await expect(coll.findOne({ name: { $regex: '^h' } })).rejects.toThrow(
      UnsupportedMongoOperation
    )
    await expect(coll.findOne({ name: { $regex: '^h' } })).rejects.toThrow('$regex')

    await expect(coll.findOne({ $where: 'true' })).rejects.toThrow(
      UnsupportedMongoOperation
    )
    await expect(coll.findOne({ $where: 'true' })).rejects.toThrow('$where')
  })

  it('unknown update operator throws UnsupportedMongoOperation', async () => {
    const mongo = new MemoryMongo()
    const coll = mongo.collection('items')
    const ins = await coll.insertOne({ name: 'test' })

    await expect(
      coll.updateOne({ _id: ins.insertedId }, { $rename: { name: 'nickname' } })
    ).rejects.toThrow(UnsupportedMongoOperation)
    await expect(
      coll.updateOne({ _id: ins.insertedId }, { $rename: { name: 'nickname' } })
    ).rejects.toThrow('$rename')
  })
})

describe('MemoryMongo integration with real Agent confirm flow', () => {
  it('runs two-message confirmation flow with no UnsupportedMongoOperation and no error logs', async () => {
    const mongo = new MemoryMongo()
    const methodsCalled: string[] = []

    // Wrap MemoryMongo in a Proxy recording every method name called on any collection
    const originalCollection = mongo.collection.bind(mongo)
    mongo.collection = (name: string) => {
      const realColl = originalCollection(name)
      return new Proxy(realColl, {
        get(target, prop, receiver) {
          const orig = Reflect.get(target, prop, receiver)
          if (typeof orig === 'function') {
            return function (...args: any[]) {
              methodsCalled.push(`${name}.${String(prop)}`)
              return orig.apply(target, args)
            }
          }
          return orig
        },
      })
    }

    setMongoDBClientProvider(() => mongo as any)

    // Capture nanosaas Logger error output
    const errorLogs: Array<{ obj?: any; msg?: string }> = []
    const originalLoggerError = Logger.prototype.error
    Logger.prototype.error = function (obj?: any, msg?: string) {
      errorLogs.push({ obj, msg })
      return originalLoggerError.call(this, obj, msg)
    }

    // Stub LLMClient.prototype.chat
    const originalChat = LLMClient.prototype.chat
    let chatCallsCount = 0

    LLMClient.prototype.chat = async function (params: any) {
      chatCallsCount++
      const origin = params.origin

      if (origin === 'fast_responder') {
        return {
          text: JSON.stringify({
            can_answer: false,
            reasoning: 'delegate to reasoning engine',
            answer: '',
            detected_language: 'en',
          }),
          toolCalls: [],
          stopReason: 'stop',
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, costInUsd: 0 },
        } as any
      }

      if (origin === 'reasoning_engine') {
        if (chatCallsCount <= 2) {
          // First turn in interactive mode: issue destructive tool call
          return {
            text: JSON.stringify({
              reasoning: 'Need to delete note',
              language: 'en',
              state: { next: 'wait' },
              actions: [{ tool: 'delete_note', arguments: { noteId: '123' } }],
              activity: 'Deleting note',
            }),
            toolCalls: [],
            stopReason: 'stop',
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, costInUsd: 0 },
          } as any
        } else {
          // After confirmation: finish with respond
          return {
            text: JSON.stringify({
              reasoning: 'Note deleted',
              language: 'en',
              state: { next: 'done' },
              actions: [{ tool: 'respond', arguments: { answer: 'Note 123 was successfully deleted.' } }],
            }),
            toolCalls: [],
            stopReason: 'stop',
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, costInUsd: 0 },
          } as any
        }
      }

      if (origin === 'approval_request') {
        return {
          text: JSON.stringify({
            reasoning: 'Asking user to confirm deletion',
            question: 'Are you sure you want to delete note 123?',
          }),
          toolCalls: [],
          stopReason: 'stop',
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, costInUsd: 0 },
        } as any
      }

      if (origin === 'confirmation_gate') {
        return {
          text: JSON.stringify({
            decision: 'CONFIRMED',
            reasoning: 'User confirmed deletion',
            acknowledgement: '',
            clarification_prompt: '',
          }),
          toolCalls: [],
          stopReason: 'stop',
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, costInUsd: 0 },
        } as any
      }

      throw new Error(`Unexpected origin in test: ${origin}`)
    }

    try {
      let deletedNoteId: string | null = null
      const deleteTool = new Tool({
        name: 'delete_note',
        description: 'Delete a note by ID',
        destructive: true,
        parameters: {
          type: 'object',
          properties: {
            noteId: { type: 'string', description: 'Id of the note' },
          },
          required: ['noteId'],
        },
        handler: async ({ noteId }: { noteId: string }) => {
          deletedNoteId = noteId
          return { data: { deleted: true, noteId } }
        },
      })

      const agent = new Agent({ loop: new AgiLoop(), tools: [deleteTool] })

      const actor = { userId: new ObjectId().toString(), profile: { email: 'tester@example.com' }, isAdmin: () => false } as any

      // First run: "delete note 123"
      const firstRun = await agent.run({
        input: { message: 'delete note 123' },
        actor,
      }) as any

      expect(firstRun.data?.state?.status).toBe(AgentStatus.AWAITING_USER_CONFIRMATION)
      expect(firstRun.data?.lastAnswer).toBe('Are you sure you want to delete note 123?')
      expect(deletedNoteId).toBeNull()

      const chatId = String(firstRun.data._id)
      expect(chatId).toBeDefined()

      // Second run: "yes"
      const secondRun = await agent.run({
        input: { chatId, message: 'yes' },
        actor,
      }) as any

      expect(secondRun.data?.lastAnswer).toBe('Note 123 was successfully deleted.')
      expect(deletedNoteId).toBe('123')

      // Assert no error logs (specifically checking traces persistence succeeds)
      const tracesErrors = errorLogs.filter(
        l => (typeof l.msg === 'string' && l.msg.includes('Failed to persist traces')) ||
             (typeof l.obj === 'string' && l.obj.includes('Failed to persist traces'))
      )
      expect(tracesErrors).toHaveLength(0)
      expect(errorLogs).toEqual([])

      // Check methods called
      expect(methodsCalled.length).toBeGreaterThan(0)
    } finally {
      LLMClient.prototype.chat = originalChat
      Logger.prototype.error = originalLoggerError
      setMongoDBClientProvider()
    }
  })

  it('crashAt(N) causes N-th write to throw SimulatedCrashError(N) without mutating, subsequent operations throw until clearCrash()', async () => {
    const mongo = new MemoryMongo()
    const coll = mongo.collection('items')

    mongo.crashAt(3)

    // Writes 1 and 2 succeed
    await coll.insertOne({ name: 'doc1' })
    await coll.insertOne({ name: 'doc2' })
    expect(mongo.writes).toBe(2)

    // Write 3 attempts and must throw SimulatedCrashError(3) BEFORE mutating
    let thrown: any
    try {
      await coll.insertOne({ name: 'doc3' })
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(SimulatedCrashError)
    expect((thrown as SimulatedCrashError).atWrite).toBe(3)
    expect(mongo.writes).toBe(2)
    expect(mongo.isCrashed).toBe(true)

    // Subsequent read throws SimulatedCrashError(3)
    await expect(coll.findOne({ name: 'doc1' })).rejects.toThrowError(SimulatedCrashError)
    await expect(coll.find().toArray()).rejects.toThrowError(SimulatedCrashError)

    // Subsequent write throws SimulatedCrashError(3)
    await expect(coll.insertOne({ name: 'doc4' })).rejects.toThrowError(SimulatedCrashError)
    expect(mongo.writes).toBe(2)

    // Clear crash: restarts process, keeps writes 1 and 2 intact, write 3 was not mutated
    mongo.clearCrash()
    expect(mongo.isCrashed).toBe(false)

    const allDocs = await coll.find().toArray()
    expect(allDocs).toHaveLength(2)
    expect(allDocs.map((d) => d.name)).toEqual(['doc1', 'doc2'])

    // New write succeeds after clearCrash
    await coll.insertOne({ name: 'doc5' })
    expect(mongo.writes).toBe(3)
    const updatedDocs = await coll.find().toArray()
    expect(updatedDocs).toHaveLength(3)
  })

  it('reset() clears crash state', async () => {
    const mongo = new MemoryMongo()
    const coll = mongo.collection('items')
    mongo.crashAt(1)

    await expect(coll.insertOne({ name: 'test' })).rejects.toThrowError(SimulatedCrashError)
    expect(mongo.isCrashed).toBe(true)

    mongo.reset()
    expect(mongo.isCrashed).toBe(false)
    expect(mongo.writes).toBe(0)

    await coll.insertOne({ name: 'afterReset' })
    expect(mongo.writes).toBe(1)
  })
})
