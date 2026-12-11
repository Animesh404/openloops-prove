// Adapted from openloops (Apache-2.0), tests/support/fake-mongo-client.ts
import { ObjectId } from 'nanosaas/db'
import { UnsupportedMongoOperation, SimulatedCrashError } from '../errors.js'

export type Doc = Record<string, any>

export type Snapshot = { readonly collections: Record<string, Doc[]> }

function clone<T>(value: T): T {
  if (value instanceof ObjectId) return new ObjectId(value.toHexString()) as T
  if (value instanceof Date) return new Date(value.getTime()) as T
  if (Array.isArray(value)) return value.map(item => clone(item)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, clone(item)])
    ) as T
  }
  return value
}

function withoutUndefined<T>(value: T): T {
  if (value instanceof ObjectId || value instanceof Date) return value
  if (Array.isArray(value)) return value.map(item => withoutUndefined(item)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, withoutUndefined(item)])
    ) as T
  }
  return value
}

const comparable = (value: any): any =>
  value instanceof Date
    ? value.getTime()
    : value instanceof ObjectId
      ? value.toHexString()
      : value

function isOperators(value: any): boolean {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !(value instanceof ObjectId) &&
    Object.keys(value).length > 0 &&
    Object.keys(value).every(key => key.startsWith('$'))
  )
}

const SUPPORTED_FILTER_OPERATORS = new Set([
  '$exists',
  '$ne',
  '$lt',
  '$lte',
  '$gt',
  '$gte',
  '$in',
  '$elemMatch',
  '$or',
  '$and',
])

const SUPPORTED_UPDATE_OPERATORS = new Set(['$set', '$unset', '$inc', '$push'])

function matchesValue(actual: any, wanted: any): boolean {
  if (isOperators(wanted)) {
    return Object.entries(wanted).every(([operator, expected]: [string, any]) => {
      if (!SUPPORTED_FILTER_OPERATORS.has(operator)) {
        throw new UnsupportedMongoOperation(`Unsupported Mongo filter operator: ${operator}`)
      }

      const present = actual !== undefined && actual !== null

      switch (operator) {
        case '$exists':
          return expected ? actual !== undefined : actual === undefined
        case '$ne':
          return comparable(actual) !== comparable(expected)
        case '$lte':
          return present && comparable(actual) <= comparable(expected)
        case '$lt':
          return present && comparable(actual) < comparable(expected)
        case '$gte':
          return present && comparable(actual) >= comparable(expected)
        case '$gt':
          return present && comparable(actual) > comparable(expected)
        case '$elemMatch':
          return (
            Array.isArray(actual) &&
            actual.some(item => matches(item, expected as Doc))
          )
        case '$in':
          return (expected as any[]).some(item =>
            (Array.isArray(actual) ? actual : [actual]).some(
              value => String(comparable(item)) === String(comparable(value))
            )
          )
        default:
          throw new UnsupportedMongoOperation(`Unsupported Mongo filter operator: ${operator}`)
      }
    })
  }

  // ObjectId and string comparison matching
  if (wanted === null) return actual == null
  return String(comparable(actual)) === String(comparable(wanted))
}

function getPath(source: Doc, path: string): any {
  return path.split('.').reduce((node: any, part) => node?.[part], source)
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    if (key.startsWith('$')) {
      if (!SUPPORTED_FILTER_OPERATORS.has(key)) {
        throw new UnsupportedMongoOperation(`Unsupported Mongo filter operator: ${key}`)
      }
      if (key === '$or') return (wanted as Doc[]).some(branch => matches(doc, branch))
      if (key === '$and') return (wanted as Doc[]).every(branch => matches(doc, branch))
    }
    return matchesValue(getPath(doc, key), wanted)
  })
}

function setPath(target: Doc, path: string, value: any): void {
  const parts = path.split('.')
  let cursor = target
  for (const part of parts.slice(0, -1)) cursor = cursor[part] ??= {}
  cursor[parts[parts.length - 1]] = value
}

function deletePath(target: Doc, path: string): void {
  const parts = path.split('.')
  let cursor: any = target
  for (const part of parts.slice(0, -1)) {
    cursor = cursor?.[part]
    if (!cursor || typeof cursor !== 'object') return
  }
  delete cursor[parts[parts.length - 1]]
}

function pushPath(target: Doc, path: string, value: any): void {
  const parts = path.split('.')
  let cursor = target
  for (const part of parts.slice(0, -1)) cursor = cursor[part] ??= {}
  const key = parts[parts.length - 1]
  if (!Array.isArray(cursor[key])) {
    cursor[key] = []
  }
  if (value && typeof value === 'object' && '$each' in value) {
    cursor[key].push(...clone(value.$each))
  } else {
    cursor[key].push(clone(value))
  }
}

function applyProjection(doc: Doc, projection?: Record<string, any>): Doc {
  if (!projection || Object.keys(projection).length === 0) {
    return clone(doc)
  }

  const entries = Object.entries(projection)
  const isInclusive = entries.some(([k, v]) => k !== '_id' && Boolean(v))

  if (isInclusive) {
    const result: Doc = {}
    if (projection._id !== 0 && doc._id !== undefined) {
      result._id = clone(doc._id)
    }
    for (const [key, val] of entries) {
      if (key === '_id') continue
      if (val) {
        const value = getPath(doc, key)
        if (value !== undefined) {
          setPath(result, key, clone(value))
        }
      }
    }
    return result
  } else {
    const result = clone(doc)
    for (const [key, val] of entries) {
      if (!val) {
        deletePath(result, key)
      }
    }
    return result
  }
}

export class MemoryCollection {
  private docs: Doc[] = []
  private readonly name: string
  private readonly owner: MemoryMongo

  constructor(name: string, owner: MemoryMongo) {
    this.name = name
    this.owner = owner
  }

  // Internal access for snapshot/restore
  _getDocs(): Doc[] {
    return this.docs
  }

  _setDocs(docs: Doc[]): void {
    this.docs = docs
  }

  async insertOne(doc: Doc): Promise<{ insertedId: ObjectId }> {
    this.owner._beforeWrite()
    const _id = doc._id instanceof ObjectId ? doc._id : (doc._id ? new ObjectId(String(doc._id)) : new ObjectId())
    const stored = clone({ ...withoutUndefined(doc), _id })
    this.docs.push(stored)
    this.owner._recordWrite(this.name, 'insertOne')
    return { insertedId: stored._id }
  }

  async insertMany(docs: Doc[]): Promise<{ insertedIds: Record<number, ObjectId> }> {
    this.owner._beforeWrite()
    const insertedIds: Record<number, ObjectId> = {}
    for (let i = 0; i < docs.length; i++) {
      const doc = docs[i]
      const _id = doc._id instanceof ObjectId ? doc._id : (doc._id ? new ObjectId(String(doc._id)) : new ObjectId())
      const stored = clone({ ...withoutUndefined(doc), _id })
      this.docs.push(stored)
      insertedIds[i] = stored._id
    }
    this.owner._recordWrite(this.name, 'insertMany')
    return { insertedIds }
  }

  async findOne(filter: Doc = {}, options?: { projection?: Record<string, any> }): Promise<Doc | null> {
    this.owner._beforeRead()
    const found = this.docs.find(doc => matches(doc, filter))
    return found ? applyProjection(found, options?.projection) : null
  }

  find(filter: Doc = {}, options?: { projection?: Record<string, any> }) {
    let projection = options?.projection

    const execute = () => {
      this.owner._beforeRead()
      return this.docs.filter(doc => matches(doc, filter))
    }

    let skipCount = 0
    let limitCount: number | undefined
    let sortSpec: Record<string, 1 | -1> | undefined

    const cursor = {
      project: (spec: Record<string, any>) => {
        projection = spec
        return cursor
      },
      skip: (count: number) => {
        skipCount = count
        return cursor
      },
      limit: (count: number) => {
        limitCount = count
        return cursor
      },
      sort: (spec: Record<string, 1 | -1>) => {
        sortSpec = spec
        return cursor
      },
      toArray: async (): Promise<Doc[]> => {
        this.owner._beforeRead()
        let results = execute()
        if (sortSpec) {
          results = results.slice().sort((a, b) => {
            for (const [key, direction] of Object.entries(sortSpec!)) {
              const left = comparable(getPath(a, key)) ?? ''
              const right = comparable(getPath(b, key)) ?? ''
              if (left !== right) return (left < right ? -1 : 1) * direction
            }
            return 0
          })
        }
        if (skipCount > 0) {
          results = results.slice(skipCount)
        }
        if (limitCount !== undefined) {
          results = results.slice(0, limitCount)
        }
        return results.map(doc => applyProjection(doc, projection))
      },
    }
    return cursor
  }

  async countDocuments(filter: Doc = {}): Promise<number> {
    this.owner._beforeRead()
    return this.docs.filter(doc => matches(doc, filter)).length
  }

  async deleteOne(filter: Doc = {}): Promise<{ deletedCount: number }> {
    this.owner._beforeRead()
    const index = this.docs.findIndex(doc => matches(doc, filter))
    if (index === -1) return { deletedCount: 0 }

    this.owner._beforeWrite()
    this.docs.splice(index, 1)
    this.owner._recordWrite(this.name, 'deleteOne')
    return { deletedCount: 1 }
  }

  async deleteMany(filter: Doc = {}): Promise<{ deletedCount: number }> {
    this.owner._beforeRead()
    const kept = this.docs.filter(doc => !matches(doc, filter))
    const deletedCount = this.docs.length - kept.length
    if (deletedCount > 0) {
      this.owner._beforeWrite()
      this.docs = kept
      this.owner._recordWrite(this.name, 'deleteMany')
    }
    return { deletedCount }
  }

  async findOneAndUpdate(
    filter: Doc,
    update: Doc,
    options: { returnDocument?: 'before' | 'after'; ignoreUndefined?: boolean } = {}
  ): Promise<Doc | null> {
    this.owner._beforeRead()
    const doc = this.docs.find(candidate => matches(candidate, filter))
    if (!doc) return null

    this.owner._beforeWrite()
    const before = clone(doc)
    this.apply(doc, update)
    this.owner._recordWrite(this.name, 'findOneAndUpdate')

    return options.returnDocument === 'before' ? before : clone(doc)
  }

  async updateOne(filter: Doc, update: Doc): Promise<{ matchedCount: number; modifiedCount: number }> {
    this.owner._beforeRead()
    const doc = this.docs.find(candidate => matches(candidate, filter))
    if (!doc) return { matchedCount: 0, modifiedCount: 0 }

    this.owner._beforeWrite()
    this.apply(doc, update)
    this.owner._recordWrite(this.name, 'updateOne')
    return { matchedCount: 1, modifiedCount: 1 }
  }

  async updateMany(filter: Doc, update: Doc): Promise<{ matchedCount: number; modifiedCount: number }> {
    this.owner._beforeRead()
    const found = this.docs.filter(candidate => matches(candidate, filter))
    if (found.length === 0) return { matchedCount: 0, modifiedCount: 0 }

    this.owner._beforeWrite()
    for (const doc of found) {
      this.apply(doc, update)
    }
    this.owner._recordWrite(this.name, 'updateMany')
    return { matchedCount: found.length, modifiedCount: found.length }
  }

  async createIndex(): Promise<string> {
    this.owner._beforeRead()
    return 'noop'
  }

  async createIndexes(definitions: unknown[] = []): Promise<string[]> {
    this.owner._beforeRead()
    return definitions.map((_, i) => `index_${i}`)
  }

  private apply(doc: Doc, update: Doc): void {
    for (const key of Object.keys(update)) {
      if (key.startsWith('$')) {
        if (!SUPPORTED_UPDATE_OPERATORS.has(key)) {
          throw new UnsupportedMongoOperation(`Unsupported Mongo update operator: ${key}`)
        }
      }
    }

    if (update.$set) {
      for (const [path, value] of Object.entries(update.$set)) {
        setPath(doc, path, clone(value))
      }
    }

    if (update.$unset) {
      for (const path of Object.keys(update.$unset)) {
        deletePath(doc, path)
      }
    }

    if (update.$inc) {
      for (const [path, amount] of Object.entries(update.$inc as Record<string, number>)) {
        const current = getPath(doc, path)
        setPath(doc, path, (current ?? 0) + amount)
      }
    }

    if (update.$push) {
      for (const [path, value] of Object.entries(update.$push)) {
        pushPath(doc, path, value)
      }
    }
  }
}

export class MemoryMongo {
  private readonly collections = new Map<string, MemoryCollection>()
  private _writes: number = 0
  private _crashAtWrite: number | null = null
  private _crashed: boolean = false
  private _crashWriteIndex: number | null = null

  onWrite?: (info: { collection: string; op: string; index: number }) => void

  get writes(): number {
    return this._writes
  }

  get isCrashed(): boolean {
    return this._crashed
  }

  crashAt(writeIndex: number | null): void {
    this._crashAtWrite = writeIndex
    this._crashed = false
    this._crashWriteIndex = null
  }

  clearCrash(): void {
    this._crashAtWrite = null
    this._crashed = false
    this._crashWriteIndex = null
  }

  _beforeWrite(): void {
    if (this._crashed) {
      throw new SimulatedCrashError(this._crashWriteIndex!)
    }
    if (this._crashAtWrite !== null && (this._writes + 1) >= this._crashAtWrite) {
      this._crashed = true
      this._crashWriteIndex = this._crashAtWrite
      throw new SimulatedCrashError(this._crashAtWrite)
    }
  }

  _beforeRead(): void {
    if (this._crashed) {
      throw new SimulatedCrashError(this._crashWriteIndex!)
    }
  }

  collection(name: string): MemoryCollection {
    if (!this.collections.has(name)) {
      this.collections.set(name, new MemoryCollection(name, this))
    }
    return this.collections.get(name)!
  }

  async db(): Promise<{ collection: (name: string) => MemoryCollection }> {
    return {
      collection: (name: string) => this.collection(name),
    }
  }

  reset(): void {
    for (const coll of this.collections.values()) {
      coll._setDocs([])
    }
    this.collections.clear()
    this._writes = 0
    this.clearCrash()
  }

  snapshot(): Snapshot {
    const collectionsRecord: Record<string, Doc[]> = {}
    for (const [name, coll] of this.collections.entries()) {
      collectionsRecord[name] = coll._getDocs().map(d => clone(d))
    }
    return { collections: collectionsRecord }
  }

  restore(snapshot: Snapshot): void {
    // Clear docs of all existing collections so collections not in snapshot become empty
    for (const coll of this.collections.values()) {
      coll._setDocs([])
    }
    for (const [name, docs] of Object.entries(snapshot.collections)) {
      const coll = this.collection(name)
      coll._setDocs(docs.map(d => clone(d)))
    }
  }

  _recordWrite(collection: string, op: string): void {
    this._writes++
    this.onWrite?.({
      collection,
      op,
      index: this._writes,
    })
  }
}
