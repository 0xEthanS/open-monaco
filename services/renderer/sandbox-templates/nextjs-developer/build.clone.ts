import { template } from './template.clone'
import 'dotenv/config'
import { defaultBuildLogger, Template } from 'e2b'

Template.build(template, {
  alias: 'nextjs-clone',
  cpuCount: 4,
  memoryMB: 4096,
  onBuildLogs: defaultBuildLogger(),
})