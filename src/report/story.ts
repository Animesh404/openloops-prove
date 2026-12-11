import type { RecordedRun, RunEvent } from '../events.js'
import type { Violation } from '../invariants/types.js'
import type { Report } from '../prove.js'
import { defaultInvariants } from '../invariants/index.js'

export interface RenderStoryFailure {
  invariant: string
  message: string
  run: RecordedRun
  violation: Violation
  seed?: number
  path?: string
  configPath?: string
  promise?: string
  source?: string
}

export function renderStory(
  failure: RenderStoryFailure,
  options?: { color?: boolean }
): string {
  const color = Boolean(options?.color)

  let promise = failure.promise
  let source = failure.source
  if (!promise || !source) {
    const inv = defaultInvariants.find((i) => i.name === failure.invariant)
    if (inv) {
      promise = promise ?? inv.promise
      source = source ?? inv.source
    }
  }

  const lines: string[] = []

  // Title line
  const cross = color ? '\x1b[31m✗\x1b[0m' : '✗'
  const title = color ? `\x1b[1m${failure.invariant}\x1b[0m` : failure.invariant
  lines.push(`${cross} ${title}`)

  // Promise and source line
  if (promise && source) {
    const text = `  ${promise} (${source})`
    lines.push(color ? `\x1b[90m${text}\x1b[0m` : text)
  } else if (promise) {
    const text = `  ${promise}`
    lines.push(color ? `\x1b[90m${text}\x1b[0m` : text)
  }

  const events = failure.run?.events ?? []
  const maxIndex =
    typeof failure.violation?.eventIndex === 'number' &&
    failure.violation.eventIndex >= 0 &&
    failure.violation.eventIndex < events.length
      ? failure.violation.eventIndex
      : events.length - 1

  const stepLines: string[] = []
  let stepNumber = 0

  for (let i = 0; i <= maxIndex; i++) {
    const ev = events[i]
    const isViolatingEvent = i === failure.violation?.eventIndex
    const desc = formatEvent(ev, isViolatingEvent)
    if (desc !== null) {
      stepNumber++
      let line = `  ${stepNumber}. ${desc}`
      if (isViolatingEvent) {
        line += color ? '   \x1b[31m← violation\x1b[0m' : '   ← violation'
      }
      stepLines.push(line)
    }
  }

  if (stepLines.length > 0) {
    lines.push('')
    lines.push(...stepLines)
  }

  // Blank line then message
  lines.push('')
  const msgText = `  ${failure.message}`
  lines.push(color ? `\x1b[31m${msgText}\x1b[0m` : msgText)

  // Replay line if seed and path are present
  if (failure.seed !== undefined && failure.path !== undefined) {
    lines.push('')
    const cfg = failure.configPath ?? 'prove.config.ts'
    const replayText = `  Replay: npx openloops-prove replay ${cfg} --seed ${failure.seed} --path ${failure.path}`
    lines.push(replayText)
  }

  return lines.join('\n')
}

function formatEvent(ev: RunEvent, isViolatingEvent: boolean): string | null {
  if (ev.type === 'model-call') {
    return null
  }

  if (ev.type === 'message') {
    const userLabel = String.fromCharCode(65 + ev.user)
    return `user ${userLabel} says ${JSON.stringify(ev.text)}`
  }

  if (ev.type === 'model-reply') {
    if (ev.origin === 'confirmation_gate') {
      let decision = 'unknown'
      if (ev.text) {
        try {
          const parsed = JSON.parse(ev.text)
          decision = parsed.decision ?? decision
        } catch {}
      }
      return `gate decides ${decision}`
    }

    if (ev.threw) {
      return `model throws "${ev.threw}"`
    }

    if (ev.turn?.kind === 'call') {
      return `model calls ${ev.turn.tool} ${JSON.stringify(ev.turn.args)}`
    }

    if (ev.turn?.kind === 'respond') {
      return `model responds ${JSON.stringify(ev.turn.answer)}`
    }

    if (ev.turn?.kind === 'ask') {
      return `model asks ${JSON.stringify(ev.turn.question)}`
    }

    if (ev.turn?.kind === 'malformed') {
      return `model outputs malformed text ${JSON.stringify(ev.turn.raw)}`
    }

    // otherwise (if ev.origin === 'reasoning_engine' or custom origin with JSON)
    if (
      ev.origin === 'reasoning_engine' ||
      (ev.text &&
        ev.origin !== 'fast_responder' &&
        ev.origin !== 'approval_request')
    ) {
      if (ev.text) {
        try {
          const parsed = JSON.parse(ev.text)
          if (Array.isArray(parsed.actions) && parsed.actions.length > 0) {
            const action = parsed.actions[0]
            if (action.tool === 'respond') {
              return `model responds ${JSON.stringify(action.arguments?.answer)}`
            }
            if (action.tool === 'ask_user') {
              return `model asks ${JSON.stringify(action.arguments?.question)}`
            }
            return `model calls ${action.tool} ${JSON.stringify(action.arguments)}`
          }
        } catch {}
      }
    }

    if (isViolatingEvent) {
      return `model reply from ${ev.origin}${ev.text ? `: ${ev.text}` : ''}`
    }

    return null
  }

  if (ev.type === 'handler-start') {
    const statusSuffix = ev.chatStatus
      ? ` while the chat is ${JSON.stringify(ev.chatStatus)}`
      : ''
    return `handler ${ev.tool} RUNS${statusSuffix}`
  }

  if (ev.type === 'crash') {
    return `process crashes at write ${ev.atWrite} (client re-sends)`
  }

  if (ev.type === 'handler-end') {
    if (!ev.ok || isViolatingEvent) {
      return `handler ${ev.tool} fails: ${ev.error}`
    }
    return null
  }

  if (ev.type === 'run-end') {
    if (isViolatingEvent) {
      const statusStr = JSON.stringify(ev.status ?? 'undefined')
      const codeSuffix = ev.errorCode ? ` (${ev.errorCode})` : ''
      return `run ends with status ${statusStr}${codeSuffix}`
    }
    return null
  }

  return null
}

export function renderReport(
  report: Report,
  options?: { color?: boolean; configPath?: string }
): string {
  const color = Boolean(options?.color)
  const configPath = options?.configPath
  const lines: string[] = []

  for (const [name, verdict] of Object.entries(report.verdicts)) {
    let symbol = '○'
    if (verdict === 'no-counterexample') {
      symbol = color ? '\x1b[32m✓\x1b[0m' : '✓'
    } else if (verdict === 'violated') {
      symbol = color ? '\x1b[31m✗\x1b[0m' : '✗'
    } else {
      symbol = color ? '\x1b[90m○\x1b[0m' : '○'
    }
    lines.push(`  ${symbol} ${name}`)
  }

  lines.push('')
  lines.push(
    `seed ${report.seed} · ${report.runs} runs · no network, no database`
  )
  if (report.crashCoverage) {
    lines.push(
      `crash sweep · ${report.crashCoverage.scenarios} scenarios · ${report.crashCoverage.crashPointsHit} write crash points hit`
    )
  }

  if (report.failures.length > 0) {
    for (const failure of report.failures) {
      lines.push('')
      lines.push(
        renderStory(
          {
            ...failure,
            configPath: failure.configPath ?? configPath,
          },
          options
        )
      )
    }
  }

  if (report.knownUpstream && report.knownUpstream.length > 0) {
    lines.push('')
    lines.push(color ? '\x1b[1mKnown upstream:\x1b[0m' : 'Known upstream:')
    for (const failure of report.knownUpstream) {
      lines.push('')
      lines.push(
        renderStory(
          {
            ...failure,
            configPath: failure.configPath ?? configPath,
          },
          options
        )
      )
    }
  }

  return lines.join('\n')
}
