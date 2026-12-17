// Exercise the local CLI catalog and the rendered picker without starting a model turn.
import {chromium} from 'playwright-core'
import {tmpdir} from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import {setTimeout as pause} from 'node:timers/promises'
import {existsSync} from 'node:fs'
import {serve,sessionFile} from '../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import {makeTempRepo} from './test/helpers.mjs'

const repo=await makeTempRepo()
const output=process.argv[2] || tmpdir()
const seen=[],errors=[]
let browser,url
async function start(){
  const session=await serve(repo.root,spec=>{
    seen.push([spec.label,spec.codexModel])
    const structured=spec.outputSchema.properties.brief ? {brief:'项目'} : {status:'needs_confirmation',detail:'请补充'}
    return {result:Promise.resolve({structured}),dispose:async()=>{}}
  })
  url=session.url
}
async function stop(){
  if(!url)return
  const response=await fetch(url+'shutdown',{method:'POST'})
  assert.equal(response.status,200)
  url=null
  for(let i=0;i<80 && existsSync(sessionFile(repo.root));i++)await pause(100)
}
async function api(action,body){
  const res=await fetch(url+'api/git-bugfix/'+action,body ? {method:'POST',body:JSON.stringify(body)} : {})
  return res.json()
}
try{
  await start()
  browser=await chromium.launch({channel:'msedge',headless:true})
  const page=await browser.newPage({viewport:{width:1360,height:850}})
  page.setDefaultTimeout(20000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(['error','warning'].includes(m.type()))errors.push(m.text())})
  const button=name=>page.getByRole('button',{name,exact:true}).first()
  const select=page.getByLabel('缺陷修复模型',{exact:true})
  const loaded=()=>page.locator('#bf-model:enabled option:nth-child(2)').waitFor({state:'attached'})
  const save=async()=>{
    await button('保存设置').click()
    await button('保存设置').waitFor({state:'hidden'})
  }
  await page.goto(url)
  assert.equal(page.url(),url)
  assert.match(await page.title(),/Git 缺陷修复台/)
  await loaded()
  const catalog=await api('models')
  assert.equal(await select.locator('option').count(),catalog.models.length+1)
  assert.equal(await select.inputValue(),'')
  const pick=catalog.models.find(m=>m.id!==catalog.defaultModel) || catalog.models[0]
  console.log('Catalog',catalog.models.length,'default',catalog.defaultModel,'selected',pick.id)
  await select.selectOption(pick.id)
  await button('刷新模型').click()
  await loaded()
  assert.equal(await select.inputValue(),pick.id)
  for(const [width,height] of [[1360,850],[390,844]]){
    await page.setViewportSize({width,height})
    await select.evaluate(element=>element.scrollIntoView({block:'center'}))
    const above=await button('选择缺陷修复技能').boundingBox(),below=await select.boundingBox()
    assert.ok(above.y+above.height<below.y && Math.abs(above.x-below.x)<1 && below.x+below.width<=width)
    await page.screenshot({path:path.join(output,'models-'+width+'.png')})
  }
  await page.setViewportSize({width:1360,height:850})
  await page.locator('.repair-options').screenshot({path:path.join(output,'model-picker.png')})
  await save()
  assert.equal((await api('settings',{codexModel:'--invalid'})).code,'invalid-model')
  await page.goto('about:blank')
  await stop()
  await start()
  await page.goto(url)
  await button('设置').click()
  await loaded()
  assert.equal(await select.inputValue(),pick.id)
  await page.route('**/api/git-bugfix/models',route=>route.fulfill({json:{ok:false,error:'模型读取失败'}}))
  await button('刷新模型').click()
  await page.getByText('模型读取失败').waitFor()
  assert.equal(await select.inputValue(),pick.id)
  await page.unroute('**/api/git-bugfix/models')
  await button('刷新模型').click()
  await loaded()
  await save()
  const {state}=await api('import-text',{content:'模拟修复'})
  const key=state.bugs[0].key
  for(const [action,body] of [['fix',{key}],['continue',{key,guidance:'继续'}]]){
    const started=await api(action,body)
    assert.ok(started.ok,started.error)
    for(let i=0;i<50;i++){
      if((await api('state')).state.counts.question)break
      await pause(200)
    }
    assert.equal((await api('state')).state.counts.question,1)
  }
  await api('import-text',{content:'模拟批量修复 A',mode:'append'})
  await api('import-text',{content:'模拟批量修复 B',mode:'append'})
  const batch=await api('batch',{parallel:2})
  assert.ok(batch.ok,batch.error)
  for(let i=0;i<80 && (await api('state')).state.batch.running;i++)await pause(200)
  assert.equal((await api('state')).state.counts.question,3)
  assert.ok(seen.length>=4 && seen.every(([,id])=>id===pick.id))
  await button('设置').click()
  await loaded()
  await select.selectOption('')
  await save()
  assert.equal((await api('state')).state.settings.codexModel,'')
  assert.deepEqual(errors,[])
  console.log('PASS picker, refresh, restart, recovery, default, console and simulated activations',seen)
}finally{
  await browser?.close()
  await stop()
  await repo.dispose()
}
