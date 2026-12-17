import {report} from './plugins/git-bugfix/skills/bugfix/scripts/lib/errors.js'
import {execFileSync} from 'node:child_process'
import {homedir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {cp,mkdir,readFile} from 'node:fs/promises'
import {codexBin,checkLogin} from './plugins/git-bugfix/skills/bugfix/scripts/codex.js'

const here=fileURLToPath(new URL('.',import.meta.url))
const market='git-bugfix-local', id='git-bugfix@'+market
const base=path.resolve(process.env.CODEX_HOME||path.join(homedir(),'.codex'),'local-marketplaces',market)
async function main(){
  if(Number(process.versions.node.split('.')[0])<20)throw Error('请安装 Node.js 20 或更新版本。')
  const bin=codexBin()
  const plugin=(...args)=>JSON.parse(execFileSync(bin,['plugin',...args,'--json'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}))
  const configured=plugin('marketplace','list').marketplaces.find(item=>item.name===market)
  if(configured&&path.relative(base,configured.root)) throw Error('已存在同名插件源，请先检查 '+configured.root)
  if(process.argv[2]==='remove'){
    if(!configured)throw Error('没有检测到本安装包注册的插件源。')
    plugin('remove',id)
    plugin('marketplace','remove',market)
    console.log('插件已卸载，项目中的缺陷记录和本地分支已保留。请重新启动客户端。')
    return
  }
  execFileSync('git',['--version'],{windowsHide:true})
  console.log('正在安装 Git 缺陷修复台…')
  await mkdir(base,{recursive:true})
  for(const dir of ['.agents','plugins'])await cp(path.join(here,dir),path.join(base,dir),{recursive:true,filter:src=>path.basename(src)!=='log'})
  if(!configured)plugin('marketplace','add',base)
  const installed=plugin('add',id)
  const item=plugin('list','-m',market).installed.find(p=>p.pluginId===id)
  if(!item?.enabled||!item.installed)throw Error('未启用，请在插件页检查 Git 缺陷修复台。')
  await readFile(path.join(installed.installedPath,'skills','bugfix','scripts','bugfix.mjs'))
  console.log('安装成功，已启用 Git 缺陷修复台 '+item.version+'。')
  try { checkLogin();console.log('Codex CLI 已登录。') }
  catch(e){console.log(e.message)}
  console.log('完全退出后重新打开 ChatGPT / Codex，在项目新对话中发送「打开 Git 缺陷修复台」。')
}
main().catch(e=>{report('install',e);console.error('操作未完成。'+e.message);process.exitCode=1})
