import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { defaultInvariants, prove } from 'openloops-prove'
import config from '../examples/support-agent/prove.config.js'

describe('example support agent and README tests', () => {
  it('runs prove on support agent over 500 runs with seed 3 without unknown failures', async () => {
    const report = await prove({
      ...config,
      runs: 500,
      seed: 3,
    })

    expect(report.failures).toEqual([])
    expect(report.ok).toBe(true)

    // Approval invariants
    expect(report.verdicts['destructive-needs-confirmation']).toBe('no-counterexample')
    expect(report.verdicts['declined-means-cancelled']).toBe('no-counterexample')
    expect(report.verdicts['unclear-asks-again']).toBe('no-counterexample')

    // Grounding invariants (all exercised)
    expect(report.verdicts['unknown-tool-never-runs']).toBe('no-counterexample')
    expect(report.verdicts['no-invented-ids']).not.toBe('not-exercised')
    expect(report.verdicts['no-repeat-after-failure']).not.toBe('not-exercised')
    // no-invented-ids hit known upstream bug laundered-id-bypass
    expect(report.verdicts['no-invented-ids']).toBe('violated')
    expect(report.verdicts['no-repeat-after-failure']).toBe('no-counterexample')

    // Tenancy invariants
    expect(report.verdicts['tenant-isolation']).toBe('no-counterexample')
    expect(report.verdicts['scoped-tool-params']).toBe('no-counterexample')

    // Termination & Replay invariants
    expect(report.verdicts['stops-by-itself']).toBe('no-counterexample')
    expect(report.verdicts['respects-budget']).toBe('no-counterexample')
    expect(report.verdicts['deterministic-replay']).toBe('no-counterexample')

    // None are not-exercised
    for (const [name, verdict] of Object.entries(report.verdicts)) {
      expect(verdict, `Invariant ${name} was not exercised`).not.toBe('not-exercised')
    }
  }, 30000)

  it('keeps README "What it checks" table in sync with defaultInvariants', () => {
    const readmePath = path.resolve(__dirname, '../README.md')
    const readmeContent = fs.readFileSync(readmePath, 'utf8')

    // Extract table under ## What it checks
    const match = readmeContent.match(/## What it checks\n\n([\s\S]*?)(?=\n\n##|$)/)
    expect(match).toBeTruthy()
    const extractedTable = match![1].trim()

    // Regenerate expected table directly from defaultInvariants
    const expectedLines = [
      '| Invariant | Promise | Source |',
      '| --- | --- | --- |',
      ...defaultInvariants.map(
        (inv) => `| \`${inv.name}\` | ${inv.promise} | \`${inv.source}\` |`
      ),
    ]
    const expectedTable = expectedLines.join('\n')

    expect(extractedTable).toBe(expectedTable)
  })
})
