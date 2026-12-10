import { describe, it, expect, beforeAll } from 'vitest'
import { spawnSync, execSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'

const rootDir = path.resolve(__dirname, '..')
const cliBin = path.join(rootDir, 'dist', 'cli.cjs')
const fixtureConfig = path.join(rootDir, 'tests', 'fixtures', 'direct-run.config.mjs')

describe('CLI test suite', () => {
  beforeAll(() => {
    if (!fs.existsSync(cliBin)) {
      execSync('npm run build', { cwd: rootDir, stdio: 'inherit' })
    }
  }, 30_000)

  it('run nonexistent-config.mjs exits 2 with Cannot load config in stderr', () => {
    const res = spawnSync('node', [cliBin, 'run', 'nonexistent-config.mjs'], {
      cwd: rootDir,
      encoding: 'utf-8',
    })

    expect(res.status).toBe(2)
    expect(res.stderr).toContain('Cannot load config')
  })

  it('run fixture exits 1, prints failure story and replays to same failure', () => {
    const runRes = spawnSync(
      'node',
      [cliBin, 'run', fixtureConfig, '--seed', '7', '--runs', '200'],
      {
        cwd: rootDir,
        encoding: 'utf-8',
        env: { ...process.env, NO_COLOR: '1' },
      }
    )

    expect(runRes.status).toBe(1)
    expect(runRes.stdout).toContain('✗ destructive-needs-confirmation')
    expect(runRes.stdout).toContain('Replay: npx openloops-prove replay')

    // Extract seed and path from replay line
    const replayMatch = runRes.stdout.match(/--seed (\d+) --path ([^\s]+)/)
    expect(replayMatch).not.toBeNull()
    const seed = replayMatch![1]
    const pathArg = replayMatch![2]

    // Run replay command
    const replayRes = spawnSync(
      'node',
      [cliBin, 'replay', fixtureConfig, '--seed', seed, '--path', pathArg],
      {
        cwd: rootDir,
        encoding: 'utf-8',
        env: { ...process.env, NO_COLOR: '1' },
      }
    )

    expect(replayRes.status).toBe(1)
    expect(replayRes.stdout).toContain('✗ destructive-needs-confirmation')
    expect(replayRes.stdout).toContain(`--seed ${seed} --path ${pathArg}`)
  }, 20_000)

  it('run with --json outputs valid JSON report', () => {
    const runRes = spawnSync(
      'node',
      [cliBin, 'run', fixtureConfig, '--seed', '7', '--runs', '200', '--json'],
      {
        cwd: rootDir,
        encoding: 'utf-8',
      }
    )

    expect(runRes.status).toBe(1)
    const json = JSON.parse(runRes.stdout)
    expect(json.ok).toBe(false)
    expect(json.seed).toBe(7)
    expect(Array.isArray(json.failures)).toBe(true)
    expect(json.failures.length).toBeGreaterThan(0)
  }, 20_000)
})
