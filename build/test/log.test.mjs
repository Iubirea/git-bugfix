import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {cp, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {createLog} from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/errors.js'

async function sandbox(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'git bugfix 日志-'))
  t.after(() => rm(dir, {recursive:true,force:true,maxRetries:5}))
  return dir
}

test('日志使用本地年月日时分秒，同秒启动保留原文件', async t => {
  const dir = await sandbox(t)
  const date = new Date(2026, 0, 2, 3, 4, 5)
  const first = createLog(dir, date)
  await writeFile(first, 'keep')
  assert.equal(path.basename(first),'20260102030405.log')
  assert.equal(path.basename(createLog(dir,date)),'20260102030405-1.log')
  assert.equal(await readFile(first,'utf8'),'keep')
})

test('独立网页启动、同源报错、复用后台、停止和重开', {timeout:30000}, async t => {
  const dir = await sandbox(t)
  const web = path.join(dir,'web')
  const logs = path.join(web,'log')
  const options = {recursive:true,filter:p=>path.basename(p)!=='log'}
  await cp(new URL('../../web/',import.meta.url),web,options)
  await cp(new URL('../../desktop/plugins/git-bugfix/',import.meta.url),path.join(web,'runtime'),options)
  const probe = createServer()
  await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve))
  const port = probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  const origin='http://127.0.0.1:'+port
  const run=(arg,portNumber=port)=>execFileSync(process.execPath,[path.join(web,'launch.mjs'),arg],{
    cwd:dir,stdio:'pipe',timeout:8000,env:{...process.env,BUGFIX_WEB_PORT:String(portNumber),GIT_BUGFIX_GLOBAL_DIR:dir},
  })
  const post=(route,body,from=origin)=>fetch(origin+route,{method:'POST',headers:{origin:from},body})
  const list=()=>readdir(logs)
  const content=f=>readFile(path.join(logs,f),'utf8')
  let running=false
  try {
    run('--background')
    running=true
    const [first]=await list()
    assert.equal((await list()).length,1)
    assert.equal((await fetch(origin+'/errors-client.js')).status,200)
    const payload=JSON.stringify({message:'demo token=hidden',stack:'Error: demo\n    at demo (http://127.0.0.1:1/client.js:1:2)'})
    assert.equal((await post('/client-error',payload,'https://example.invalid')).status,403)
    assert.equal(await content(first),'')
    assert.equal((await post('/client-error',payload)).status,200)
    assert.match(await content(first), /at demo/)
    assert.doesNotMatch(await content(first), /hidden/)
    assert.equal((await post('/open','relative')).status,400)
    assert.match(await content(first),/at projectRoot/)
    const saved=await content(first)
    run('--background')
    assert.equal((await list()).length,2)
    await post('/client-error',payload)
    assert.equal(await content(first),saved)
    const second=(await list()).find(f=>f!==first)
    assert.match(await content(second),/at demo/)
    run('--stop')
    running=false
    await delay(250)
    run('--background')
    running=true
    assert.equal((await list()).length,3)
    assert.throws(()=>run('--serve',0))
    const files=await list()
    assert.equal(files.length,4)
    assert.ok((await Promise.all(files.map(content))).some(s=>s.includes('端口号无效')&&s.includes('at ')))
    assert.ok(!(await readdir(dir)).includes('log'))
  } finally {
    if(running)run('--stop')
  }
})
