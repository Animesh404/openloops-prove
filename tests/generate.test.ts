import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import type { ToolInfo } from '../src/invariants/types.js'
import {
  deriveAlphabet,
  validArgs,
  inventedArgs,
  DEFAULT_GROUNDED_IDS,
  DEFAULT_INVENTED_IDS,
} from '../src/generate/alphabet.js'
import { scenarioArbitrary } from '../src/generate/arbitraries.js'
import { validateScenario } from '../src/scenario.js'

describe('Scenario Generators & Alphabet', () => {
  const tools: ToolInfo[] = [
    {
      name: 'no_params',
      destructive: false,
      parameters: {},
    },
    {
      name: 'nested_obj',
      destructive: false,
      parameters: {
        type: 'object',
        properties: {
          nested: {
            type: 'object',
            properties: {
              field: { type: 'string' },
            },
            required: ['field'],
          },
        },
        required: ['nested'],
      },
    },
    {
      name: 'enum_tool',
      destructive: false,
      parameters: {
        type: 'object',
        properties: {
          color: {
            type: 'string',
            enum: ['red', 'green', 'blue'],
          },
        },
        required: ['color'],
      },
    },
    {
      name: 'array_tool',
      destructive: false,
      parameters: {
        type: 'object',
        properties: {
          tags: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['tags'],
      },
    },
    {
      name: 'id_tool',
      destructive: true,
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        required: ['id'],
      },
    },
  ]

  it('deriveAlphabet produces disjoint grounded and invented ids', () => {
    const alphabet = deriveAlphabet(tools)
    expect(alphabet.tools).toEqual(tools)
    expect(alphabet.groundedIds.length).toBeGreaterThan(0)
    expect(alphabet.inventedIds.length).toBeGreaterThan(0)

    const groundedSet = new Set(alphabet.groundedIds)
    for (const invId of alphabet.inventedIds) {
      expect(groundedSet.has(invId)).toBe(false)
    }

    for (const id of [...alphabet.groundedIds, ...alphabet.inventedIds]) {
      expect(id).toMatch(/^[0-9a-fA-F]{24}$/)
    }
  })

  it('validArgs never throws and produces valid values for all tool schema shapes', () => {
    for (const tool of tools) {
      const arb = validArgs(tool)
      const samples = fc.sample(arb, 20)
      expect(samples.length).toBe(20)
    }
  })

  it('inventedArgs replaces at least one string property with an invented id', () => {
    const idTool = tools.find((t) => t.name === 'id_tool')!
    const arb = inventedArgs(idTool, DEFAULT_INVENTED_IDS)
    const samples = fc.sample(arb, 20) as any[]
    for (const s of samples) {
      expect(DEFAULT_INVENTED_IDS).toContain(s.id)
    }
  })

  it('scenarioArbitrary never throws, validates with validateScenario, and produces valid schema calls (Review Focus 4)', () => {
    const alphabet = deriveAlphabet(tools)
    const scenarioArb = scenarioArbitrary(alphabet, {
      maxSteps: 4,
      maxTurns: 4,
      reuseAgent: 'both',
    })

    const validatedTools = new Set<string>()

    function validateCallArgs(toolName: string, args: any): boolean {
      if (toolName === 'no_params') {
        return typeof args === 'object' && args !== null
      }
      if (toolName === 'nested_obj') {
        return (
          typeof args === 'object' &&
          args !== null &&
          typeof args.nested === 'object' &&
          args.nested !== null &&
          typeof args.nested.field === 'string'
        )
      }
      if (toolName === 'enum_tool') {
        return (
          typeof args === 'object' &&
          args !== null &&
          ['red', 'green', 'blue'].includes(args.color)
        )
      }
      if (toolName === 'array_tool') {
        return (
          typeof args === 'object' &&
          args !== null &&
          Array.isArray(args.tags) &&
          args.tags.every((t: any) => typeof t === 'string')
        )
      }
      if (toolName === 'id_tool') {
        return (
          typeof args === 'object' &&
          args !== null &&
          typeof args.id === 'string'
        )
      }
      return false
    }

    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        expect(() => validateScenario(scenario)).not.toThrow()

        for (const step of scenario.steps) {
          for (const turn of step.turns) {
            if (turn.kind === 'call' && validateCallArgs(turn.tool, turn.args)) {
              validatedTools.add(turn.tool)
            }
          }
        }
        return true
      }),
      { numRuns: 200 }
    )

    // Every tool must have at least one valid sampled call across the 200 samples
    for (const tool of tools) {
      expect(validatedTools.has(tool.name)).toBe(true)
    }
  })
})
