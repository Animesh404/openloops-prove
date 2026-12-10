import fc from 'fast-check'
import type { ToolInfo } from '../invariants/types.js'

export const DEFAULT_GROUNDED_IDS = [
  '507f1f77bcf86cd799439011',
  '507f1f77bcf86cd799439012',
  '507f1f77bcf86cd799439013',
]

export const DEFAULT_INVENTED_IDS = [
  '607f1f77bcf86cd799439091',
  '607f1f77bcf86cd799439092',
]

export interface Alphabet {
  tools: ToolInfo[]
  groundedIds: string[]
  inventedIds: string[]
}

export function deriveAlphabet(tools: ToolInfo[]): Alphabet {
  return {
    tools,
    groundedIds: [...DEFAULT_GROUNDED_IDS],
    inventedIds: [...DEFAULT_INVENTED_IDS],
  }
}

function schemaToArbitrary(
  schema: any,
  stringPool?: string[],
  depth = 0
): fc.Arbitrary<unknown> {
  if (depth > 6 || !schema || typeof schema !== 'object') {
    return fc.constant('val')
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return fc.constantFrom(...schema.enum)
  }

  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const nonNull = schema.anyOf.filter((b: any) => b && b.type !== 'null')
    const branches = (nonNull.length > 0 ? nonNull : schema.anyOf).map(
      (b: any) => schemaToArbitrary(b, stringPool, depth + 1)
    )
    return branches.length === 1 ? branches[0] : fc.oneof(...branches)
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    const nonNull = schema.oneOf.filter((b: any) => b && b.type !== 'null')
    const branches = (nonNull.length > 0 ? nonNull : schema.oneOf).map(
      (b: any) => schemaToArbitrary(b, stringPool, depth + 1)
    )
    return branches.length === 1 ? branches[0] : fc.oneof(...branches)
  }

  const type = schema.type

  if (type === 'string') {
    const pool =
      stringPool && stringPool.length > 0
        ? [...new Set([...stringPool, 'alpha', 'beta'])]
        : ['alpha', 'beta', 'gamma']
    return fc.constantFrom(...pool)
  }

  if (type === 'integer') {
    return fc.integer({ min: 1, max: 100 })
  }

  if (type === 'number') {
    return fc.oneof(
      fc.integer({ min: 1, max: 100 }),
      fc.double({ min: 1, max: 100, noNaN: true })
    )
  }

  if (type === 'boolean') {
    return fc.boolean()
  }

  if (type === 'array' || schema.items) {
    const itemArb = schema.items
      ? schemaToArbitrary(schema.items, stringPool, depth + 1)
      : fc.constant('item')
    return fc.array(itemArb, { maxLength: 3 })
  }

  if (type === 'object' || schema.properties) {
    if (
      !schema.properties ||
      typeof schema.properties !== 'object' ||
      Object.keys(schema.properties).length === 0
    ) {
      return fc.constant({})
    }
    const propKeys = Object.keys(schema.properties)
    const recordModel: Record<string, fc.Arbitrary<unknown>> = {}
    for (const k of propKeys) {
      recordModel[k] = schemaToArbitrary(
        schema.properties[k],
        stringPool,
        depth + 1
      )
    }
    const requiredKeys = Array.isArray(schema.required)
      ? schema.required.filter(
          (k: any) => typeof k === 'string' && k in recordModel
        )
      : []
    return fc.record(recordModel, { requiredKeys, noNullPrototype: true })
  }

  return fc.constant('val')
}

function findStringPaths(
  schema: any,
  currentPath: string[] = [],
  visited = new Set<any>()
): string[][] {
  if (
    !schema ||
    typeof schema !== 'object' ||
    visited.has(schema) ||
    currentPath.length > 5
  ) {
    return []
  }
  visited.add(schema)

  if (schema.type === 'string' || (Array.isArray(schema.enum) && schema.enum.length > 0)) {
    return [currentPath]
  }

  if (Array.isArray(schema.anyOf)) {
    const paths: string[][] = []
    for (const b of schema.anyOf) {
      paths.push(...findStringPaths(b, currentPath, visited))
    }
    return paths
  }

  if (schema.type === 'object' || schema.properties) {
    const paths: string[][] = []
    if (schema.properties && typeof schema.properties === 'object') {
      for (const [k, propSchema] of Object.entries(schema.properties)) {
        paths.push(...findStringPaths(propSchema, [...currentPath, k], visited))
      }
    }
    return paths
  }

  return []
}

function setDeepProperty(obj: any, path: string[], value: unknown): void {
  if (path.length === 0) return
  let current = obj
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]
    if (!current[key] || typeof current[key] !== 'object') {
      current[key] = {}
    }
    current = current[key]
  }
  current[path[path.length - 1]] = value
}

export function validArgs(
  tool: ToolInfo,
  stringPool?: string[]
): fc.Arbitrary<unknown> {
  try {
    const params = tool.parameters as any
    if (
      !params ||
      typeof params !== 'object' ||
      (!params.properties &&
        params.type !== 'string' &&
        params.type !== 'number' &&
        params.type !== 'integer' &&
        params.type !== 'boolean' &&
        params.type !== 'array' &&
        !params.anyOf &&
        !params.oneOf) ||
      (params.properties &&
        typeof params.properties === 'object' &&
        Object.keys(params.properties).length === 0)
    ) {
      return fc.constant({})
    }
    return schemaToArbitrary(params, stringPool)
  } catch {
    return fc.constant({})
  }
}

export function inventedArgs(
  tool: ToolInfo,
  inventedIds: string[]
): fc.Arbitrary<unknown> {
  try {
    const params = tool.parameters as any
    const stringPaths = findStringPaths(params)
    if (stringPaths.length === 0) {
      return validArgs(tool)
    }

    return fc
      .tuple(
        validArgs(tool),
        fc.constantFrom(...inventedIds),
        fc.integer({ min: 0, max: stringPaths.length - 1 })
      )
      .map(([args, id, idx]) => {
        const path = stringPaths[idx]
        if (path.length === 0) {
          return id
        }
        const cloned =
          args && typeof args === 'object'
            ? JSON.parse(JSON.stringify(args))
            : {}
        setDeepProperty(cloned, path, id)
        return cloned
      })
  } catch {
    return validArgs(tool)
  }
}
