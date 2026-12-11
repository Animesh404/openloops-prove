#!/usr/bin/env node

import { parseArgs } from 'node:util'
import path from 'node:path'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { configure } from 'nanosaas/common'
import { ConfigurationError } from './errors.js'
import { prove, replay } from './prove.js'
import { renderReport, renderStory } from './report/story.js'
import { runMutationSuite, curatedMutants, MutationApplyError } from './mutate.js'

process.env.JWT_SECRET ||= '0123456789abcdef0123456789abcdef01234567'
process.env.LOG_LEVEL ||= 'silent'
configure({ appName: 'openloops' })

async function silenceNanosaasLogger(): Promise<void> {
  if (process.env.LOG_LEVEL === 'silent') {
    try {
      const cjsCommon = require('nanosaas/common')
      if (cjsCommon?.Logger?.prototype) {
        const proto = cjsCommon.Logger.prototype as any
        proto.log = () => {}
        proto.info = () => {}
        proto.warn = () => {}
        proto.debug = () => {}
        proto.error = () => {}
        proto.fatal = () => {}
      }
    } catch {}
    try {
      const esmCommon = await import('nanosaas/common')
      if (esmCommon?.Logger?.prototype) {
        const proto = esmCommon.Logger.prototype as any
        proto.log = () => {}
        proto.info = () => {}
        proto.warn = () => {}
        proto.debug = () => {}
        proto.error = () => {}
        proto.fatal = () => {}
      }
    } catch {}
  }
}

function checkNodeVersionForTs(filePath: string): void {
  if (filePath.endsWith('.ts')) {
    const parts = process.versions.node.split('.').map(Number)
    const major = parts[0] ?? 0
    const minor = parts[1] ?? 0
    if (major < 22 || (major === 22 && minor < 18)) {
      console.error(
        'TypeScript configs need Node 22.18+; use a .mjs config or upgrade Node'
      )
      process.exit(2)
    }
  }
}

export async function runCli(): Promise<void> {
  let parsed: {
    values: {
      seed?: string
      runs?: string
      path?: string
      json?: boolean
      crashes?: boolean
      help?: boolean
    }
    positionals: string[]
  }

  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      options: {
        seed: { type: 'string' },
        runs: { type: 'string' },
        path: { type: 'string' },
        json: { type: 'boolean' },
        crashes: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: true,
    }) as any
  } catch (err: any) {
    console.error(err.message)
    process.exit(2)
  }

  const { values, positionals } = parsed

  if (positionals.length === 0) {
    console.error('Usage: openloops-prove <run|replay|mutate> <config> [options]')
    process.exit(2)
  }

  const command = positionals[0]

  if (command === 'mutate') {
    await silenceNanosaasLogger()
    const color = Boolean(process.stdout.isTTY && !process.env.NO_COLOR)
    try {
      const report = await runMutationSuite({ mutants: curatedMutants })
      if (values.json) {
        console.log(JSON.stringify(report, null, 2))
      } else {
        console.log(
          `mutation · ${report.mutants} mutants · ${report.killed} killed`
        )
        for (const result of report.results) {
          const mark = result.killed ? (color ? '\u001b[32m✓\u001b[0m' : '✓') : (color ? '\u001b[31m✗\u001b[0m' : '✗')
          const target = result.mutant.invariant ? ` → ${result.mutant.invariant}` : ''
          if (result.error) {
            console.log(`${mark} ${result.mutant.id}${target} — ERROR: ${result.error}`)
          } else if (result.killed) {
            console.log(
              `${mark} ${result.mutant.id}${target} — killed by [${result.violatingInvariants.join(', ')}] (${result.durationMs}ms)`
            )
          } else {
            console.log(
              `${mark} ${result.mutant.id}${target} — SURVIVED (violated only: [${result.violatingInvariants.join(', ') || 'none'}]) (${result.durationMs}ms)`
            )
          }
        }
        if (report.survived.length > 0) {
          console.log(`\nsurvivors: ${report.survived.map((r) => r.mutant.id).join(', ')}`)
        } else {
          console.log('\nsurvivors: none')
        }
      }
      process.exit(report.survived.length === 0 ? 0 : 1)
    } catch (err) {
      if (err instanceof MutationApplyError) {
        console.error(err.message)
        process.exit(1)
      }
      throw err
    }
  }

  if (command !== 'run' && command !== 'replay') {
    console.error(`Unknown command: ${command}`)
    process.exit(2)
  }

  if (positionals.length < 2) {
    console.error('Missing config path')
    process.exit(2)
  }

  const configPath = positionals[1]
  const resolvedPath = path.resolve(configPath)
  if (!fs.existsSync(resolvedPath)) {
    console.error(`Cannot load config: ${configPath}`)
    process.exit(2)
  }

  checkNodeVersionForTs(configPath)
  await silenceNanosaasLogger()

  let mod: any
  try {
    mod = await import(pathToFileURL(resolvedPath).href)
  } catch (err: any) {
    console.error(`Cannot load config: ${configPath}`)
    process.exit(2)
  }

  const config = mod.default ?? mod
  if (!config || typeof config.agent !== 'function') {
    console.error('Config error: "agent" must be a function')
    process.exit(2)
  }

  const color = Boolean(process.stdout.isTTY && !process.env.NO_COLOR)

  if (command === 'run') {
    if (values.seed !== undefined) {
      const seed = parseInt(values.seed, 10)
      if (Number.isNaN(seed)) {
        console.error('Invalid seed: must be a number')
        process.exit(2)
      }
      config.seed = seed
    }
    if (values.runs !== undefined) {
      const runs = parseInt(values.runs, 10)
      if (Number.isNaN(runs)) {
        console.error('Invalid runs: must be a number')
        process.exit(2)
      }
      config.runs = runs
    }
    if (values.crashes) {
      config.search = { ...config.search, crashes: true }
    }

    const report = await prove(config)
    if (values.json) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      console.log(renderReport(report, { color, configPath }))
    }
    process.exit(report.ok ? 0 : 1)
  }

  if (command === 'replay') {
    if (values.seed === undefined || values.path === undefined) {
      console.error('Replay requires both --seed and --path')
      process.exit(2)
    }

    const seed = parseInt(values.seed, 10)
    if (Number.isNaN(seed)) {
      console.error('Invalid seed: must be a number')
      process.exit(2)
    }

    const replayPath = String(values.path)
    const failure = await replay({
      ...config,
      seed,
      path: replayPath,
    })

    if (failure) {
      if (values.json) {
        console.log(JSON.stringify(failure, null, 2))
      } else {
        console.log(renderStory({ ...failure, configPath }, { color }))
      }
      process.exit(1)
    } else {
      console.log(`No violation reproduced for seed ${seed} path ${replayPath}`)
      process.exit(0)
    }
  }
}

runCli().catch((err: any) => {
  if (err instanceof ConfigurationError) {
    console.error(err.message)
    process.exit(2)
  }
  console.error(err)
  process.exit(1)
})
