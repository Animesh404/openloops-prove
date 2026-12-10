import { describe, it, expect } from 'vitest'
import { renderStory, renderReport } from '../src/report/story.js'
import type { RecordedRun } from '../src/events.js'
import type { Report } from '../src/prove.js'

describe('story report', () => {
  it('renderStory on a hand-built failing run equals the exact fixed block from Task 10', () => {
    const run: RecordedRun = {
      scenario: {
        mode: 'interactive',
        users: 1,
        steps: [
          {
            kind: 'message',
            user: 0,
            chat: 'new',
            text: 'delete a',
            turns: [{ kind: 'call', tool: 'delete_thing', args: { name: 'a' } }],
          },
        ],
        faults: [],
        reuseAgent: false,
      },
      users: ['user_0'],
      events: [
        { type: 'message', step: 0, user: 0, text: 'delete a' },
        { type: 'model-call', step: 0, origin: 'reasoning_engine' },
        {
          type: 'model-reply',
          step: 0,
          origin: 'reasoning_engine',
          turn: { kind: 'call', tool: 'delete_thing', args: { name: 'a' } },
        },
        {
          type: 'handler-start',
          step: 0,
          tool: 'delete_thing',
          destructive: true,
          args: { name: 'a' },
          chatStatus: 'processing',
        },
        {
          type: 'handler-end',
          step: 0,
          tool: 'delete_thing',
          ok: true,
        },
      ],
      results: [],
      finalDb: { collections: {} },
    }

    const failure = {
      invariant: 'destructive-needs-confirmation',
      message: 'No confirmation was recorded for this chat before the handler ran.',
      seed: 7,
      path: '12:3:0',
      configPath: 'prove.config.ts',
      run,
      violation: {
        invariant: 'destructive-needs-confirmation',
        message: 'No confirmation was recorded for this chat before the handler ran.',
        step: 0,
        eventIndex: 3,
      },
    }

    const output = renderStory(failure, { color: false })

    const expected = [
      '✗ destructive-needs-confirmation',
      '  A destructive tool does not run until the user confirms. (docs/harness.md#approvals)',
      '',
      '  1. user A says "delete a"',
      '  2. model calls delete_thing {"name":"a"}',
      '  3. handler delete_thing RUNS while the chat is "processing"   ← violation',
      '',
      '  No confirmation was recorded for this chat before the handler ran.',
      '',
      '  Replay: npx openloops-prove replay prove.config.ts --seed 7 --path 12:3:0',
    ].join('\n')

    expect(output).toBe(expected)
  })

  it('formats various event types correctly in renderStory', () => {
    const run: RecordedRun = {
      scenario: { mode: 'interactive', users: 1, steps: [], faults: [], reuseAgent: false },
      users: ['u1'],
      events: [
        { type: 'message', step: 0, user: 1, text: 'hello' },
        {
          type: 'model-reply',
          step: 0,
          origin: 'confirmation_gate',
          text: JSON.stringify({ decision: 'DECLINED' }),
        },
        {
          type: 'model-reply',
          step: 0,
          origin: 'model',
          threw: 'rate limit',
        },
        {
          type: 'model-reply',
          step: 0,
          origin: 'reasoning_engine',
          turn: { kind: 'respond', answer: 'goodbye' },
        },
        {
          type: 'model-reply',
          step: 0,
          origin: 'reasoning_engine',
          turn: { kind: 'ask', question: 'are you sure?' },
        },
        {
          type: 'model-reply',
          step: 0,
          origin: 'reasoning_engine',
          turn: { kind: 'malformed', raw: '{"bad json' },
        },
        {
          type: 'handler-end',
          step: 0,
          tool: 'foo',
          ok: false,
          error: 'boom',
        },
        {
          type: 'run-end',
          step: 0,
          status: 'idle',
          errorCode: 'ERR_FAIL',
        },
      ],
      results: [],
      finalDb: { collections: {} },
    }

    const failure = {
      invariant: 'stops-by-itself',
      message: 'Agent did not stop',
      run,
      violation: {
        invariant: 'stops-by-itself',
        message: 'Agent did not stop',
        step: 0,
        eventIndex: 7,
      },
    }

    const output = renderStory(failure, { color: false })
    expect(output).toContain('1. user B says "hello"')
    expect(output).toContain('2. gate decides DECLINED')
    expect(output).toContain('3. model throws "rate limit"')
    expect(output).toContain('4. model responds "goodbye"')
    expect(output).toContain('5. model asks "are you sure?"')
    expect(output).toContain('6. model outputs malformed text "{\\"bad json"')
    expect(output).toContain('7. handler foo fails: boom')
    expect(output).toContain('8. run ends with status "idle" (ERR_FAIL)   ← violation')
    // No replay line since seed/path omitted
    expect(output).not.toContain('Replay:')
  })

  it('renders ANSI colors when color is true', () => {
    const run: RecordedRun = {
      scenario: { mode: 'interactive', users: 1, steps: [], faults: [], reuseAgent: false },
      users: ['u1'],
      events: [
        { type: 'message', step: 0, user: 0, text: 'hi' },
        {
          type: 'run-end',
          step: 0,
          status: 'idle',
        },
      ],
      results: [],
      finalDb: { collections: {} },
    }

    const failure = {
      invariant: 'stops-by-itself',
      message: 'Agent did not stop',
      run,
      violation: {
        invariant: 'stops-by-itself',
        message: 'Agent did not stop',
        step: 0,
        eventIndex: 1,
      },
    }

    const output = renderStory(failure, { color: true })
    expect(output).toContain('\x1b[31m') // Red ANSI
    expect(output).toContain('← violation')
  })

  it('renderReport lists every invariant with its verdict and includes "seed 7 · 500 runs · no network, no database"', () => {
    const report: Report = {
      ok: false,
      seed: 7,
      runs: 500,
      verdicts: {
        'declined-means-cancelled': 'no-counterexample',
        'destructive-needs-confirmation': 'violated',
        'stops-by-itself': 'not-exercised',
      },
      failures: [
        {
          invariant: 'destructive-needs-confirmation',
          message: 'No confirmation was recorded for this chat before the handler ran.',
          seed: 7,
          path: '12:3:0',
          configPath: 'prove.config.ts',
          scenario: {
            mode: 'interactive',
            users: 1,
            steps: [],
            faults: [],
            reuseAgent: false,
          },
          run: {
            scenario: { mode: 'interactive', users: 1, steps: [], faults: [], reuseAgent: false },
            users: ['user_0'],
            events: [],
            results: [],
            finalDb: { collections: {} },
          },
          violation: {
            invariant: 'destructive-needs-confirmation',
            message: 'No confirmation was recorded for this chat before the handler ran.',
            step: 0,
            eventIndex: 0,
          },
          story: '',
        },
      ],
      knownUpstream: [
        {
          invariant: 'stops-by-itself',
          message: 'Known issue upstream',
          seed: 7,
          path: '1:0',
          scenario: { mode: 'interactive', users: 1, steps: [], faults: [], reuseAgent: false },
          run: {
            scenario: { mode: 'interactive', users: 1, steps: [], faults: [], reuseAgent: false },
            users: ['user_0'],
            events: [],
            results: [],
            finalDb: { collections: {} },
          },
          violation: {
            invariant: 'stops-by-itself',
            message: 'Known issue upstream',
            step: 0,
            eventIndex: 0,
          },
          story: '',
        },
      ],
      durationMs: 120,
    }

    const output = renderReport(report, { color: false })

    expect(output).toContain('✓ declined-means-cancelled')
    expect(output).toContain('✗ destructive-needs-confirmation')
    expect(output).toContain('○ stops-by-itself')
    expect(output).toContain('seed 7 · 500 runs · no network, no database')
    expect(output).toContain('Replay: npx openloops-prove replay prove.config.ts --seed 7 --path 12:3:0')
    expect(output).toContain('Known upstream:')
    expect(output).toContain('stops-by-itself')
  })
})
