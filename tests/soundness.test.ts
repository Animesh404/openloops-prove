import { describe, it, expect } from 'vitest'
import { Agent } from 'openloops/core'
import { AgiLoop } from 'openloops/loops'
import { Tool } from 'openloops/tools'
import { prove } from '../src/prove.js'

describe('soundness test suite', () => {
  const lookupOrderTool = new Tool({
    name: 'lookup_order',
    description: 'looks up an order',
    destructive: false,
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'id' } },
      required: ['id'],
    },
    handler: async (params: any) => ({
      data: { orderId: params.id, status: 'shipped' },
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
    handler: async (params: any) => ({
      data: { deleted: params.id },
    }),
  })

  const tools = [lookupOrderTool, deleteThingTool]

  it(
    'prove with stock AgiLoop over 5000 runs has 0 unknown failures',
    async () => {
      const start = performance.now()
      const report = await prove({
        agent: () => new Agent({ loop: new AgiLoop(), tools }),
        runs: 5000,
        seed: 2026,
      })
      const wallTime = Math.round(performance.now() - start)
      console.log(
        `5,000-run soundness wall time: ${wallTime} ms (durationMs: ${report.durationMs} ms, runs: ${report.runs})`
      )
      console.log('knownUpstream found:', report.knownUpstream.map((k) => k.invariant))
      if (report.failures.length > 0) {
        console.error('Unexpected failures:', JSON.stringify(report.failures, null, 2))
      }

      expect(report.failures).toEqual([])
      expect(report.ok).toBe(true)
    },
    60_000
  )
})
