export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigurationError'
  }
}

export class WorldBusyError extends Error {
  constructor(message: string = 'Another World is already active') {
    super(message)
    this.name = 'WorldBusyError'
  }
}

export class UnsupportedMongoOperation extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsupportedMongoOperation'
  }
}

export class SimulatedCrashError extends Error {
  override readonly name = 'SimulatedCrashError'
  constructor(readonly atWrite: number) {
    super(`Simulated crash at write ${atWrite}`)
  }
}
