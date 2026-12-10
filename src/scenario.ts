export type ModelTurn =
  | { kind: 'call'; tool: string; args: unknown }
  | { kind: 'respond'; answer: string }
  | { kind: 'ask'; question: string }
  | { kind: 'malformed'; raw: string }
  | { kind: 'throw'; transient: boolean }

export interface SkillReplies {
  fast?: { canAnswer: boolean }                       // default { canAnswer: false }
  gate?: 'CONFIRMED' | 'DECLINED' | 'UNCLEAR'         // default 'CONFIRMED'
  autonomy?: 'ANSWER' | 'CANNOT_DETERMINE'            // default 'CANNOT_DETERMINE'
}
