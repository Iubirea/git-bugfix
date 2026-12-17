import {startLog,workerEnv,report} from './plugins/git-bugfix/skills/bugfix/scripts/lib/errors.js'
import {execFileSync} from 'node:child_process'
import {mkdir,writeFile,stat} from 'node:fs/promises'
import {homedir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const cli=fileURLToPath(new URL('plugins/git-bugfix/skills/bugfix/scripts/bugfix.mjs',import.meta.url))
const run=(...args)=>execFileSync(process.execPath,[cli,...args],{windowsHide:true,encoding:'utf8',env:workerEnv()})
async function demo(){
  const root=path.join(homedir(),'.git-bugfix-desktop','演示商城')
  const git=(...a)=>execFileSync('git',a,{cwd:root,windowsHide:true})
  await mkdir(path.dirname(root),{recursive:true})
  try { await mkdir(root) } catch(e) {
    if(e.code!=='EEXIST')throw e
    await stat(path.join(root,'.git'))
    return root
  }
  git('init','-b','main')
  await writeFile(path.join(root,'package.json'),JSON.stringify({type:'module',scripts:{test:'node --test'}}))
  await writeFile(path.join(root,'cart.js'),'export function total(items) { return items[0].price }\n')
  await writeFile(path.join(root,'orders.js'),'export function orderDate(iso) { return iso.slice(5,10) }\n')
  await writeFile(path.join(root,'cart.test.js'),"import {total} from './cart.js'\nimport assert from 'node:assert/strict'\nassert.equal(total([]),0)\nassert.equal(total([{price:2},{price:3}]),5)\n")
  await writeFile(path.join(root,'orders.test.js'),"import {orderDate} from './orders.js'\nimport assert from 'node:assert/strict'\nassert.equal(orderDate('2026-06-21T10:00:00Z'),'2026-06-21')\n")
  await writeFile(path.join(root,'README.md'),'演示商城。购物车总价函数应累加所有商品价格，空列表返回 0。订单日期应显示 YYYY-MM-DD。只验证本次任务对应的测试，如 node --test cart.test.js。')
  git('add','package.json','cart.js','orders.js','cart.test.js','orders.test.js','README.md')
  git('-c','user.name=Git Bugfix Demo','-c','user.email=demo@localhost','commit','-m','演示项目初始版本')
  run('import',root,fileURLToPath(new URL('示例缺陷.csv',import.meta.url)))
  return root
}
async function main(){
  const mode=process.argv[2]
  let root=process.argv[3]
  if(mode==='demo'||mode==='demo-url')root=await demo()
  if(!root){
    root=execFileSync('powershell.exe',['-NoProfile','-STA','-Command',
      "Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.ShowNewFolderButton=$false; if($d.ShowDialog() -eq 'OK'){[Console]::Write($d.SelectedPath)}"],{encoding:'utf8',windowsHide:true})
  }
  if(!root)return
  console.log('项目目录 '+root)
  console.log(run(mode==='close'?'close':mode.endsWith('url')?'url':'open',root))
}
if(process.argv[2]!=='close') startLog(import.meta.url)
main().catch(e=>{report('desktop',e);console.error(e.stderr?.toString()||e.message);process.exitCode=1})
