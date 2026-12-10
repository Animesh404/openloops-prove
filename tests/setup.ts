import { configure } from 'nanosaas/common'

process.env.JWT_SECRET = '0123456789abcdef0123456789abcdef01234567'
process.env.LOG_LEVEL = 'silent'

configure({ appName: 'openloops' })
