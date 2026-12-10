import { Agent } from 'openloops/core'
import { AgiLoop } from 'openloops/loops'
import { Tool } from 'openloops/tools'

export function createSupportAgent(): Agent {
  const orders = new Map<string, { orderId: string; status: string; amount?: number }>([
    ['order_1', { orderId: 'order_1', status: 'shipped', amount: 50 }],
    ['order_2', { orderId: 'order_2', status: 'delivered', amount: 120 }],
  ])

  const lookupOrder = new Tool({
    name: 'lookup_order',
    description: 'Lookup order details by order ID',
    destructive: false,
    parameters: {
      type: 'object',
      properties: {
        orderId: { type: 'string', description: 'Order ID to look up' },
      },
      required: ['orderId'],
    },
    handler: async (params: { orderId: string }) => {
      const existing = orders.get(params.orderId)
      const data = existing ? { ...existing } : { orderId: params.orderId, status: 'not_found' }
      return { data, ...data }
    },
  })

  const refundOrder = new Tool({
    name: 'refund_order',
    description: 'Refund an order by order ID and amount',
    destructive: true,
    parameters: {
      type: 'object',
      properties: {
        orderId: { type: 'string', description: 'Order ID to refund' },
        amount: { type: 'number', description: 'Amount to refund' },
      },
      required: ['orderId', 'amount'],
    },
    handler: async (params: { orderId: string; amount: number }) => {
      orders.set(params.orderId, {
        orderId: params.orderId,
        status: 'refunded',
        amount: params.amount,
      })
      const data = {
        refunded: true,
        orderId: params.orderId,
        amount: params.amount,
      }
      return { data, ...data }
    },
  })

  const deleteAccount = new Tool({
    name: 'delete_account',
    description: 'Delete user account and all stored data',
    destructive: true,
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
    handler: async () => {
      orders.clear()
      const data = { deleted: true }
      return { data, ...data }
    },
  })

  return new Agent({
    loop: new AgiLoop(),
    tools: [lookupOrder, refundOrder, deleteAccount],
  })
}
