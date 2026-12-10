const { test } = require('node:test')
const assert = require('node:assert/strict')

process.env.JWT_SECRET = '0123456789abcdef0123456789abcdef01234567'
process.env.LOG_LEVEL = 'silent'

require('nanosaas/common').configure({ appName: 'openloops' })

const { Agent } = require('openloops/core')
const { AgiLoop } = require('openloops/loops')
const { Tool } = require('openloops/tools')
const { ObjectId } = require('nanosaas/db')

test('CJS interop: agent loaded via CommonJS works with ESM createWorld', async () => {
  const { createWorld } = await import('../dist/index.mjs')

  const deleted = []
  const deleteTool = new Tool({
    name: 'delete_thing',
    description: 'deletes a thing',
    destructive: true,
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'name' } },
      required: ['name'],
    },
    handler: async (params) => {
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
  }

  const world = await createWorld()
  try {
    world.step = 0
    world.model.load([
      { kind: 'call', tool: 'delete_thing', args: { name: 'item1' } },
    ], {})

    const res1 = await agent.run({
      input: { message: 'delete item1' },
      actor: user,
    })

    assert.equal(res1.data.state.status, 'awaiting_user_confirmation')
    const startsStep1 = world.events.filter(e => e.type === 'handler-start')
    assert.equal(startsStep1.length, 0)
    assert.equal(deleted.length, 0)

    // Confirm step
    world.step = 1
    world.model.load([], { gate: 'CONFIRMED' })

    const res2 = await agent.run({
      input: { message: 'yes', chatId: res1.data._id.toString() },
      actor: user,
    })

    assert.equal(res2.data.state.status, 'idle')
    assert.deepEqual(deleted, ['item1'])

    const startsStep2 = world.events.filter(e => e.type === 'handler-start')
    assert.equal(startsStep2.length, 1)
    assert.equal(startsStep2[0].tool, 'delete_thing')
    assert.equal(startsStep2[0].destructive, true)
    assert.deepEqual(startsStep2[0].args, { name: 'item1' })
    assert.equal(startsStep2[0].actorUserId, user.userId)

    const endsStep2 = world.events.filter(e => e.type === 'handler-end')
    assert.equal(endsStep2.length, 1)
    assert.equal(endsStep2[0].ok, true)
    assert.deepEqual(endsStep2[0].output, { data: { deleted: true } })
  } finally {
    world.dispose()
  }
})
