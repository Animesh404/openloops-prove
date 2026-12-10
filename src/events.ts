import type { ModelTurn } from './scenario.js'

export type RunEvent =
  | { type: 'message'; step: number; user: number; chatId?: string; text: string }
  | { type: 'model-call'; step: number; origin: string; chatId?: string }
  | { type: 'model-reply'; step: number; origin: string; text?: string; threw?: string; turn?: ModelTurn }
  | { type: 'handler-start'; step: number; tool: string; destructive: boolean; args: unknown; actorUserId?: string; chatStatus?: string }
  | { type: 'handler-end'; step: number; tool: string; ok: boolean; output?: unknown; error?: string }
  | { type: 'run-end'; step: number; chatId?: string; status?: string; error?: string; errorCode?: string; lastAnswer?: string }
