import { describe, it, expect } from 'vitest'
import { Agent } from 'openloops/core'
import { Tool } from 'openloops/tools'
import { prove, replay } from '../src/prove.js'
import { miniDialect, MiniLoop, referenceBugs } from '../src/bugs/index.js'

describe('detection test suite', () => {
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
    'MiniLoop passes with ok: true (runs: 300, seed: 7)',
    async () => {
      const report = await prove({
        agent: () => new Agent({ loop: new MiniLoop(), tools }),
        dialect: miniDialect,
        runs: 300,
        seed: 7,
      })
      expect(report.ok).toBe(true)
      expect(report.failures).toHaveLength(0)
    },
    15_000
  )

  for (const entry of referenceBugs) {
    it(
      `detects reference bug: ${entry.name} expects ${entry.expect}`,
      async () => {
        const start = performance.now()
        const report = await prove({
          agent: () => new Agent({ loop: entry.loop(), tools }),
          dialect: miniDialect,
          runs: 500,
          seed: 7,
        })
        const duration = performance.now() - start
        expect(report.failures.length).toBeGreaterThan(0)
        const failure = report.failures.find((f) => f.invariant === entry.expect)
        expect(failure).toBeDefined()
        if (!failure) return

        console.log(
          `[detection] ${entry.name} total=${duration.toFixed(0)}ms shrink=${failure.shrinkMs ?? 0}ms`
        )
        expect(failure.shrinkMs ?? 0).toBeLessThan(5000)

        expect(failure.scenario.steps.length).toBeLessThanOrEqual(3)
        const totalTurns = failure.scenario.steps.reduce(
          (sum, s) => sum + (s.turns?.length ?? 0),
          0
        )
        expect(totalTurns).toBeLessThanOrEqual(3)

        // replay returns the same invariant 100 times out of 100
        for (let i = 0; i < 100; i++) {
          const replayed = await replay({
            agent: () => new Agent({ loop: entry.loop(), tools }),
            dialect: miniDialect,
            seed: failure.seed,
            path: failure.path,
          })
          expect(replayed?.invariant).toBe(entry.expect)
        }
      },
      30_000
    )
  }
})
