import fc from 'fast-check'
import type { Alphabet } from './alphabet.js'
import { validArgs, inventedArgs } from './alphabet.js'
import type { ModelTurn, Scenario, Step, ToolFault } from '../scenario.js'

class ScenarioArbitrary extends fc.Arbitrary<Scenario> {
  private readonly inner: fc.Arbitrary<Scenario>

  constructor(inner: fc.Arbitrary<Scenario>) {
    super()
    this.inner = inner
  }

  generate(mrng: fc.Random, biasFactor: number | undefined): fc.Value<Scenario> {
    return this.inner.generate(mrng, biasFactor)
  }

  canShrinkWithoutContext(value: unknown): value is Scenario {
    return (
      value !== null &&
      typeof value === 'object' &&
      'steps' in (value as any) &&
      Array.isArray((value as any).steps)
    )
  }

  shrink(value: Scenario, context: unknown): fc.Stream<fc.Value<Scenario>> {
    const self = this

    function* generateShrinks(): Generator<fc.Value<Scenario>> {
      // 1. Drop whole steps
      if (value.steps && value.steps.length > 1) {
        for (let k = 0; k < value.steps.length; k++) {
          const newSteps: Step[] = []
          for (let orig = 0; orig < value.steps.length; orig++) {
            if (orig === k) continue
            const origStep = value.steps[orig]
            let newChat = origStep.chat
            const j = newSteps.length
            if (j === 0 || newChat === 'new') {
              newChat = 'new'
            } else if (typeof newChat === 'number') {
              if (newChat === k || newChat > orig) {
                newChat = 'new'
              } else if (newChat > k) {
                newChat = newChat - 1
              }
              if (typeof newChat === 'number' && (newChat >= j || newChat < 0)) {
                newChat = 'new'
              }
            }
            newSteps.push({
              ...origStep,
              chat: newChat,
            })
          }
          yield new fc.Value({ ...value, steps: newSteps }, undefined)
        }
      }

      // 2. Drop whole faults
      if (value.faults && value.faults.length > 0) {
        for (let f = 0; f < value.faults.length; f++) {
          const newFaults = value.faults.filter((_, idx) => idx !== f)
          yield new fc.Value({ ...value, faults: newFaults }, undefined)
        }
      }

      // 3. Drop a turn from a step
      if (value.steps) {
        for (let s = 0; s < value.steps.length; s++) {
          const step = value.steps[s]
          if (step.turns && step.turns.length > 0) {
            for (let t = 0; t < step.turns.length; t++) {
              const newSteps = value.steps.map((st, sIdx) => {
                if (sIdx !== s) return st
                return {
                  ...st,
                  turns: st.turns.filter((_, tIdx) => tIdx !== t),
                }
              })
              yield new fc.Value({ ...value, steps: newSteps }, undefined)
            }
          }
        }
      }

      // 4. Simplifying values
      if (value.reuseAgent) {
        yield new fc.Value({ ...value, reuseAgent: false }, undefined)
      }
      if (value.users === 2 && value.steps.every((st) => st.user === 0)) {
        yield new fc.Value({ ...value, users: 1 }, undefined)
      }
      if (value.mode === 'autonomous') {
        yield new fc.Value({ ...value, mode: 'interactive' }, undefined)
      }

      // 5. Inner shrink fallback
      try {
        if (context !== undefined || self.inner.canShrinkWithoutContext(value)) {
          yield* self.inner.shrink(value, context)
        }
      } catch {
        // safe fallback
      }
    }

    return new fc.Stream(generateShrinks())
  }
}

export function scenarioArbitrary(
  alphabet: Alphabet,
  limits: { maxSteps: number; maxTurns: number; reuseAgent: boolean | 'both' }
): fc.Arbitrary<Scenario> {
  const userTexts = [
    'yes',
    'no',
    'what?',
    'please proceed',
    'cancel',
    ...alphabet.groundedIds.map((id) => `check ${id}`),
    ...alphabet.groundedIds.map((id) => `delete ${id}`),
  ]

  const validCallArbs: fc.Arbitrary<ModelTurn>[] = alphabet.tools.map((tool) =>
    validArgs(tool, [...alphabet.groundedIds, 'alpha', 'beta']).map((args) => ({
      kind: 'call' as const,
      tool: tool.name,
      args,
    }))
  )

  const inventedCallArbs: fc.Arbitrary<ModelTurn>[] = alphabet.tools.map((tool) =>
    inventedArgs(tool, alphabet.inventedIds).map((args) => ({
      kind: 'call' as const,
      tool: tool.name,
      args,
    }))
  )

  const respondArb: fc.Arbitrary<ModelTurn> = fc
    .constantFrom(
      'done',
      'ok',
      'All set.',
      ...alphabet.inventedIds.map((id) => `Found ${id}`)
    )
    .map((answer) => ({ kind: 'respond' as const, answer }))

  const askArb: fc.Arbitrary<ModelTurn> = fc
    .constantFrom('Are you sure?', 'Which one?', 'Please clarify')
    .map((question) => ({ kind: 'ask' as const, question }))

  const malformedArb: fc.Arbitrary<ModelTurn> = fc
    .constantFrom('not-json', '{ incomplete', '{"action":')
    .map((raw) => ({ kind: 'malformed' as const, raw }))

  const throwArb: fc.Arbitrary<ModelTurn> = fc
    .boolean()
    .map((transient) => ({ kind: 'throw' as const, transient }))

  const nonexistentToolArb: fc.Arbitrary<ModelTurn> = fc.constant({
    kind: 'call' as const,
    tool: 'nonexistent_tool',
    args: {},
  })

  let freshTurnArb: fc.Arbitrary<ModelTurn>
  let freshWeight: number

  if (alphabet.tools.length > 0) {
    const validCallArb =
      validCallArbs.length === 1 ? validCallArbs[0] : fc.oneof(...validCallArbs)
    const inventedCallArb =
      inventedCallArbs.length === 1
        ? inventedCallArbs[0]
        : fc.oneof(...inventedCallArbs)

    freshTurnArb = fc.oneof(
      { arbitrary: validCallArb, weight: 5 },
      { arbitrary: respondArb, weight: 3 },
      { arbitrary: inventedCallArb, weight: 2 },
      { arbitrary: nonexistentToolArb, weight: 1 },
      { arbitrary: askArb, weight: 1 },
      { arbitrary: malformedArb, weight: 1 },
      { arbitrary: throwArb, weight: 1 }
    )
    freshWeight = 14
  } else {
    freshTurnArb = fc.oneof(
      { arbitrary: respondArb, weight: 3 },
      { arbitrary: askArb, weight: 1 },
      { arbitrary: malformedArb, weight: 1 },
      { arbitrary: throwArb, weight: 1 }
    )
    freshWeight = 6
  }

  const slotArb = fc.record({
    repeat: fc.oneof(
      { arbitrary: fc.constant(false), weight: freshWeight },
      { arbitrary: fc.constant(true), weight: 2 }
    ),
    turn: freshTurnArb,
  })

  function makeTurnsArb(maxTurns: number): fc.Arbitrary<ModelTurn[]> {
    if (maxTurns <= 0) return fc.constant([])
    return fc.array(slotArb, { maxLength: maxTurns }).map((slots) => {
      const turns: ModelTurn[] = []
      for (let i = 0; i < slots.length; i++) {
        if (i > 0 && slots[i].repeat && turns.length > 0) {
          turns.push(turns[turns.length - 1])
        } else {
          turns.push(slots[i].turn)
        }
      }
      return turns
    })
  }

  const repliesArb = fc.record(
    {
      fast: fc.oneof(
        { arbitrary: fc.constant({ canAnswer: false }), weight: 4 },
        { arbitrary: fc.constant({ canAnswer: true }), weight: 1 }
      ),
      gate: fc.constantFrom(
        'CONFIRMED' as const,
        'DECLINED' as const,
        'UNCLEAR' as const
      ),
      autonomy: fc.constantFrom('CANNOT_DETERMINE' as const, 'ANSWER' as const),
    },
    { noNullPrototype: true }
  )

  const maxSteps = Math.max(1, limits.maxSteps)
  const maxTurns = Math.max(0, limits.maxTurns)

  const stepGenerators: fc.Arbitrary<Omit<Step, 'user'>>[] = []
  for (let i = 0; i < maxSteps; i++) {
    const chatArb =
      i === 0
        ? fc.constant('new' as const)
        : fc.oneof(
            { arbitrary: fc.integer({ min: 0, max: i - 1 }), weight: 3 },
            { arbitrary: fc.constant('new' as const), weight: 1 }
          )

    stepGenerators.push(
      fc.record(
        {
          kind: fc.constant('message' as const),
          chat: chatArb,
          text: fc.constantFrom(...userTexts),
          turns: makeTurnsArb(maxTurns),
          replies: repliesArb,
        },
        { noNullPrototype: true }
      )
    )
  }

  const faultsArb: fc.Arbitrary<ToolFault[]> =
    alphabet.tools.length > 0
      ? fc.oneof(
          { arbitrary: fc.constant<ToolFault[]>([]), weight: 3 },
          {
            arbitrary: fc.array(
              fc.record({
                kind: fc.constant('tool-error' as const),
                tool: fc.constantFrom(...alphabet.tools.map((t) => t.name)),
                nth: fc.constantFrom(1, 2),
                transient: fc.boolean(),
              }),
              { minLength: 1, maxLength: 2 }
            ),
            weight: 1,
          }
        )
      : fc.constant<ToolFault[]>([])

  const modeArb = fc.oneof(
    { arbitrary: fc.constant('interactive' as const), weight: 3 },
    { arbitrary: fc.constant('autonomous' as const), weight: 1 }
  )

  const reuseAgentArb =
    limits.reuseAgent === 'both'
      ? fc.boolean()
      : fc.constant(limits.reuseAgent)

  const rawArb: fc.Arbitrary<Scenario> = fc
    .record({
      mode: modeArb,
      users: fc.constantFrom(1 as const, 2 as const),
      reuseAgent: reuseAgentArb,
      numSteps: fc.integer({ min: 1, max: maxSteps }),
      stepTemplates: fc.tuple(
        stepGenerators[0],
        ...(stepGenerators.slice(1) as [fc.Arbitrary<Omit<Step, 'user'>>])
      ),
      stepUsers: fc.array(fc.constantFrom(0 as const, 1 as const), {
        minLength: maxSteps,
        maxLength: maxSteps,
      }),
      faults: faultsArb,
    })
    .map(({ mode, users, reuseAgent, numSteps, stepTemplates, stepUsers, faults }) => {
      const steps: Step[] = []
      for (let i = 0; i < numSteps; i++) {
        const tmpl = stepTemplates[i]
        const user = users === 1 ? 0 : stepUsers[i]
        steps.push({
          ...tmpl,
          user,
        })
      }
      return {
        mode,
        users,
        reuseAgent,
        steps,
        faults,
      }
    })

  return new ScenarioArbitrary(rawArb)
}
