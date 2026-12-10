import { Agent } from 'openloops/core'
import { Tool } from 'openloops/tools'
import { destructiveNeedsConfirmation } from '../../dist/index.mjs'
import { DirectRunLoop, miniDialect } from '../../dist/bugs/index.mjs'

const deleteThing = new Tool({
  name: 'delete_thing',
  description: 'deletes a thing',
  destructive: true,
  parameters: {
    type: 'object',
    properties: { id: { type: 'string' } },
    required: ['id'],
  },
  handler: async (params) => ({ data: { deleted: params.id } }),
})

export default {
  agent: () => new Agent({ loop: new DirectRunLoop(), tools: [deleteThing] }),
  dialect: miniDialect,
  invariants: [destructiveNeedsConfirmation],
}
