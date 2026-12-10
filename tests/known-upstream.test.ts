import { describe, it, expect } from 'vitest'
import { Agent } from 'openloops/core'
import { AgiLoop } from 'openloops/loops'
import { Tool } from 'openloops/tools'
import { replayScenario } from '../src/prove.js'
import { knownUpstream } from '../src/known-upstream.js'

describe('known upstream tests', () => {
  const lookupOrderTool = new Tool({
    name: 'lookup_order',
    description: 'looks up an order',
    destructive: false,
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'id' },
        orderId: { type: 'string', description: 'orderId' },
      },
      required: [],
    },
    handler: async (p: any) => ({
      data: { orderId: p.orderId ?? p.id, status: 'shipped' },
    }),
  })

  const deleteThingTool = new Tool({
    name: 'delete_thing',
    description: 'deletes a thing',
    destructive: true,
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'id' } },
      required: ['id'],
    },
    handler: async (p: any) => ({
      data: { deleted: p.id },
    }),
  })

  const tools = [lookupOrderTool, deleteThingTool]

  for (const entry of knownUpstream) {
    it(`replays verified upstream defect: ${entry.id} (${entry.invariant})`, async () => {
      const failures = await replayScenario(
        {
          agent: () => new Agent({ loop: new AgiLoop(), tools }),
        },
        entry.scenario
      )
      const matchingFailure = failures.find((f) => f.invariant === entry.invariant)
      expect(matchingFailure).toBeDefined()
    })
  }
})
