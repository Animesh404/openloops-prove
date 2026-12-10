import { WorldBusyError } from '../errors.js'
import type { RunEvent } from '../events.js'
import type { Dialect } from './dialects.js'
import { MemoryMongo } from './memory-mongo.js'
import { ScriptedModel } from './scripted-model.js'
import { installSeams } from './seams.js'

export interface World {
  readonly mongo: MemoryMongo
  readonly model: ScriptedModel
  readonly events: RunEvent[]
  step: number
  reset(): void
  dispose(): void
}

let activeWorld: World | null = null
let isCreatingWorld = false

export function getActiveWorld(): World | null {
  return activeWorld
}

class WorldImpl implements World {
  readonly mongo: MemoryMongo
  readonly model: ScriptedModel
  readonly events: RunEvent[] = []
  step: number = 0
  onBeforeHandler?: (toolName: string) => void | Promise<void>
  private disposed = false
  private readonly seamRestorer: () => void

  constructor(mongo: MemoryMongo, model: ScriptedModel, seamRestorer: () => void) {
    this.mongo = mongo
    this.model = model
    this.seamRestorer = seamRestorer
  }

  reset(): void {
    this.mongo.reset()
    this.model.reset()
    this.events.length = 0
    this.step = 0
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.seamRestorer()
    if (activeWorld === this) {
      activeWorld = null
    }
  }
}

export async function createWorld(options?: {
  dialects?: Record<string, Dialect>
}): Promise<World> {
  if (activeWorld !== null || isCreatingWorld) {
    throw new WorldBusyError()
  }

  isCreatingWorld = true
  try {
    const mongo = new MemoryMongo()
    const model = new ScriptedModel(options?.dialects)
    const seamRestorer = await installSeams(() => activeWorld)
    const world = new WorldImpl(mongo, model, seamRestorer)
    activeWorld = world
    return world
  } catch (err) {
    activeWorld = null
    throw err
  } finally {
    isCreatingWorld = false
  }
}
