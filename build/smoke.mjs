import {spawnSync} from 'node:child_process'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../',import.meta.url))
const home = mkdtempSync(join(tmpdir(),'bugfix-smoke-'))
try {
  const result = spawnSync(process.execPath, [
    '--test', 'build/test/log.test.mjs', 'build/test/web.test.mjs', 'build/test/git.test.mjs',
  ], {
    cwd:root, stdio:'inherit', timeout:60000,
    env:{...process.env, HOME:home, USERPROFILE:home, CODEX_HOME:join(home,'.codex'),
      GIT_BUGFIX_GLOBAL_DIR:join(home,'state'), GIT_BUGFIX_PARENT_LOG:''},
  })
  if(result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  rmSync(home,{recursive:true,force:true,maxRetries:5})
}
