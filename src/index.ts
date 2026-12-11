declare const __PACKAGE_VERSION__: string | undefined

export const version: string =
  typeof __PACKAGE_VERSION__ !== 'undefined'
    ? __PACKAGE_VERSION__
    : '0.1.0'

export { createWorld, type World } from './world/world.js'
export { MemoryMongo, type Doc, type Snapshot } from './world/memory-mongo.js'
export { ScriptedModel, type ModelCall } from './world/scripted-model.js'
export { stockDialects, type Dialect, type DialectContext } from './world/dialects.js'
export { ConfigurationError, WorldBusyError, UnsupportedMongoOperation, SimulatedCrashError } from './errors.js'
export type { RunEvent, StepResult, RecordedRun } from './events.js'
export { normalize } from './events.js'
export type {
  ModelTurn,
  SkillReplies,
  MessageStep,
  Step,
  ToolFault,
  CrashFault,
  Fault,
  Scenario,
} from './scenario.js'
export { validateScenario } from './scenario.js'
export { runScenario, type AgentFactory } from './runner.js'
export * from './invariants/index.js'
export {
  deriveAlphabet,
  validArgs,
  inventedArgs,
  DEFAULT_GROUNDED_IDS,
  DEFAULT_INVENTED_IDS,
  type Alphabet,
} from './generate/alphabet.js'
export { scenarioArbitrary } from './generate/arbitraries.js'
export { runCrashSweep, type CrashSweepResult } from './crash-sweep.js'
export {
  prove,
  replay,
  replayScenario,
  type ProveConfig,
  type Failure,
  type Report,
} from './prove.js'
export { knownUpstream, type KnownUpstream } from './known-upstream.js'
export { renderStory, renderReport, type RenderStoryFailure } from './report/story.js'
export {
  runMutationSuite,
  curatedMutants,
  resolveOpenloopsRoot,
  MutationApplyError,
  type Mutant,
  type MutantResult,
  type MutationReport,
} from './mutate.js'


