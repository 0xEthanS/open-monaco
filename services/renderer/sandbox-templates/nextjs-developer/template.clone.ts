import { Template } from 'e2b'

export const template = Template()
  // Minimal image: Node + git + curl, no baked app, no start command.
  // The /api/sandboxv3 route clones a repo, installs it, and starts the dev
  // server at runtime. Built under a NEW alias ("nextjs-clone") so it never
  // touches the existing "nextjs-developer" template the v2 renderer uses.
  .fromNodeImage('24')
  .aptInstall('git')
  .aptInstall('curl')
  .setWorkdir('/home/user')