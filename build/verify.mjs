import {chromium} from 'playwright-core'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {codexBin} from '../desktop/plugins/git-bugfix/skills/bugfix/scripts/codex.js'
const browser=await chromium.launch({channel:'msedge',headless:true})
try{
  const page=await browser.newPage()
  await page.goto(pathToFileURL('dist/Git-Bugfix-新手图文教程.html').href)
  const ready=await page.locator('a.screen img').evaluateAll(images=>images.filter(i=>i.complete&&i.naturalWidth>0).length)
  console.log('loaded tutorial screenshots:',ready)
  assert.equal(ready,7)
  await page.locator('a.screen').first().click()
  assert.ok(await page.locator('dialog').isVisible())
}finally{await browser.close()}
const cli=spawn(codexBin(),['app-server','--listen','stdio://'],{stdio:['pipe','pipe','ignore'],windowsHide:true})
const timer=setTimeout(()=>{cli.kill();console.log('Timed out')},10000)
const send=(obj)=>cli.stdin.write(JSON.stringify(obj)+'\n')
createInterface({input:cli.stdout}).on('line',line=>{
 let msg
 try{msg=JSON.parse(line)}catch{return}
 if(msg.id===1){
  send({method:'initialized'})
  send({method:'skills/list',id:2,params:{cwds:[process.cwd()],forceReload:true}})
 }
 if(msg.id===2){
  console.log(msg.error?.message||'app-server skills/list')
  for(const it of msg.result?.data||[]){
    console.log(it.skills.filter(s=>s.path?.includes('git-bugfix')).map(s=>[s.name,s.enabled,s.path]))
    console.log(it.errors?.filter(s=>s.path?.includes('git-bugfix')))
  }
  clearTimeout(timer)
  cli.stdin.end()
  cli.kill()
 }
})
send({method:'initialize',id:1,params:{clientInfo:{name:'git-bugfix-verification',title:'Git Bugfix',version:'0.4.1'},capabilities:{experimentalApi:true}}})
