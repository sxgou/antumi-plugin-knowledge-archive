import { runPlugin } from '@antumi/plugin-sdk'
import manifest from '../manifest.json' with { type: 'json' }
import { commands, events, schedules } from './handlers.js'

runPlugin({ manifest, events: { ...events() }, schedules: { ...schedules }, commands: { ...commands } })