import {startLog} from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/errors.js'
import {getAsset} from 'node:sea'
import {mkdir,writeFile,copyFile,chmod} from 'node:fs/promises'
import {dirname,join} from 'node:path'

if (!process.argv.includes('--stop') && process.argv[3] !== 'close') startLog(process.execPath)
const mode = process.argv[2] || DEFAULT_MODE
if (process.argv[2]) process.argv.splice(2,1)
if (mode === 'cli') await import('../../desktop/plugins/git-bugfix/skills/bugfix/scripts/bugfix.mjs')
else if (mode === 'web') {
  if (!process.argv[2]) process.argv.push('--open')
  await import('../../web/launch.mjs')
} else if (mode === 'install' || mode === 'remove') {
  if (mode === 'remove') process.argv[2]='remove'
  await import('../../desktop/install.mjs')
} else throw Error('未知操作')

export async function installFiles(base) {
  for (const file of PLUGIN_FILES) {
    const dest=join(base,file)
    await mkdir(dirname(dest),{recursive:true})
    await writeFile(dest,Buffer.from(getAsset(file)))
  }
  const bin=join(base,'plugins/git-bugfix/skills/bugfix/scripts/Git-Bugfix.exe')
  await mkdir(dirname(bin),{recursive:true})
  await copyFile(process.execPath,bin)
  await chmod(bin,0o755)
}
