import { createRequire } from 'node:module'
import { LLMClient as StaticLLMClient } from 'openloops/clients'
import { Tool as StaticTool } from 'openloops/tools'
import { setMongoDBClientProvider as staticSetMongo } from 'nanosaas/db'
import { patchLLMChat, patchToolRun } from './probes.js'
import type { World } from './world.js'

function getCjsRequire(): NodeRequire | undefined {
  if (typeof require === 'function') {
    return require
  }
  try {
    const metaUrl = typeof import.meta !== 'undefined' ? import.meta.url : undefined
    if (metaUrl) {
      return createRequire(metaUrl)
    }
  } catch {
    // ignore
  }
  return undefined
}

export interface LoadedSeams {
  llmClients: (typeof StaticLLMClient)[]
  tools: (typeof StaticTool)[]
  mongoProviders: (typeof staticSetMongo)[]
}

export async function loadSeams(): Promise<LoadedSeams> {
  const llmClients = new Set<any>([StaticLLMClient])
  const tools = new Set<any>([StaticTool])
  const mongoProviders = new Set<any>([staticSetMongo])

  // CommonJS require
  try {
    const req = getCjsRequire()
    if (req) {
      const cjsClients = req('openloops/clients')
      if (cjsClients?.LLMClient) llmClients.add(cjsClients.LLMClient)
      const cjsTools = req('openloops/tools')
      if (cjsTools?.Tool) tools.add(cjsTools.Tool)
      const cjsDb = req('nanosaas/db')
      if (cjsDb?.setMongoDBClientProvider) mongoProviders.add(cjsDb.setMongoDBClientProvider)
    }
  } catch {
    // ignore
  }

  // Dynamic import
  try {
    const esmClients = await import('openloops/clients')
    if (esmClients?.LLMClient) llmClients.add(esmClients.LLMClient)
    const esmTools = await import('openloops/tools')
    if (esmTools?.Tool) tools.add(esmTools.Tool)
    const esmDb = await import('nanosaas/db')
    if (esmDb?.setMongoDBClientProvider) mongoProviders.add(esmDb.setMongoDBClientProvider)
  } catch {
    // ignore
  }

  return {
    llmClients: Array.from(llmClients),
    tools: Array.from(tools),
    mongoProviders: Array.from(mongoProviders),
  }
}

export async function installSeams(
  getActiveWorld: () => World | null
): Promise<() => void> {
  const { llmClients, tools, mongoProviders } = await loadSeams()

  const restorers: (() => void)[] = []

  for (const clientClass of llmClients) {
    restorers.push(patchLLMChat(clientClass, getActiveWorld))
  }

  for (const toolClass of tools) {
    restorers.push(patchToolRun(toolClass, getActiveWorld))
  }

  for (const setMongo of mongoProviders) {
    setMongo(() => {
      const world = getActiveWorld()
      return world ? (world.mongo as any) : undefined
    })
    restorers.push(() => {
      setMongo(() => {
        throw new Error('openloops-prove world was disposed')
      })
    })
  }

  return () => {
    for (let i = restorers.length - 1; i >= 0; i--) {
      restorers[i]()
    }
  }
}
