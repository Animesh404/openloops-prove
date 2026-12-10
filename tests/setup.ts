import { configure, Logger } from 'nanosaas/common'

process.env.JWT_SECRET = '0123456789abcdef0123456789abcdef01234567'
process.env.LOG_LEVEL = 'silent'

configure({ appName: 'openloops' })

// Silence noisy JSON logs from nanosaas Logger during test runs
const proto = Logger.prototype as any
proto.log = () => {}
proto.info = () => {}
proto.warn = () => {}
proto.debug = () => {}
