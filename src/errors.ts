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
