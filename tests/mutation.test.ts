import { describe, it, expect } from 'vitest'
import {
  runMutationSuite,
  curatedMutants,
  MutationApplyError,
} from '../src/mutate.js'

describe('mutation suite', () => {
  it(
    'kills every curated mutant (100% kill rate) with no survivors or errors',
    async () => {
      const report = await runMutationSuite({ mutants: curatedMutants })

      // Every curated mutant applies (exact-once find) and is killed.
      expect(report.mutants).toBe(curatedMutants.length)
      expect(report.killed).toBe(report.mutants)
      expect(report.survived).toHaveLength(0)

      for (const result of report.results) {
        expect(result.error, `mutant ${result.mutant.id} errored`).toBeUndefined()
        expect(result.killed, `mutant ${result.mutant.id} survived`).toBe(true)
        expect(result.durationMs).toBeGreaterThanOrEqual(0)

        // The declared victim invariant must actually have fired on the mutant
        // (and not merely a pre-existing baseline violation).
        if (result.mutant.invariant) {
          expect(
            result.violatingInvariants,
            `mutant ${result.mutant.id} did not violate its target invariant`
          ).toContain(result.mutant.invariant)
        }
      }

      console.log(
        `[mutation] ${report.killed}/${report.mutants} killed · ` +
          report.results
            .map((r) => `${r.mutant.id}→${r.mutant.invariant ?? '?'}(${r.durationMs}ms)`)
            .join(', ')
      )
    },
    60_000
  )

  it('rejects a deliberately invalid mutant instead of silently passing', async () => {
    const invalid = {
      ...curatedMutants[0],
      id: 'invalid-mutant',
      find: 'this string does not exist in the openloops source at all',
      replace: 'does not matter',
    }

    await expect(
      runMutationSuite({ mutants: [invalid] })
    ).rejects.toThrowError(MutationApplyError)
  })

  it('rejects a mutant whose find string occurs more than once', async () => {
    const duplicated = {
      ...curatedMutants[0],
      id: 'ambiguous-mutant',
      // "return" occurs many times in agent.js — not an exact-once match.
      target: 'dist/harness/agent.js',
      find: 'return false;',
      replace: 'return true;',
    }

    await expect(
      runMutationSuite({ mutants: [duplicated] })
    ).rejects.toThrowError(/expected exactly once/)
  })
})
