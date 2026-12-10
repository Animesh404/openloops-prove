import { Agent } from 'openloops/core'
import { AgiLoop } from 'openloops/loops'
import { version } from '../src/index'

test('real openloops loads and the package exposes its version', () => {
  expect(new Agent({ loop: new AgiLoop() })).toBeInstanceOf(Agent)
  expect(version).toMatch(/^\d+\.\d+\.\d+/)
})
