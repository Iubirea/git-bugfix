import {chromium} from 'playwright-core'
import {serve} from '../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import {execFileSync} from 'node:child_process'
import {writeFile,mkdir,readFile} from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
const root=path.resolve('build',Date.now().toString(),'演示商城')
const git=(...a)=>execFileSync('git',a,{cwd:root,encoding:'utf8'}).trim()
await mkdir(root,{recursive:true})
git('init','-b','main')
const before='export function total(items) { return items[0].price }\n'
await writeFile(path.join(root,'cart.js'),before)
git('add','cart.js')
git('-c','user.name=Demo','-c','user.email=demo@localhost','commit','-m','initial')
git('branch','bugfix/bug-user')
const edgeEnv={...process.env};process.env.USERPROFILE=path.resolve(root,'..','profile')
process.env.HOME=process.env.USERPROFILE
for(const where of [root,process.env.USERPROFILE])for(const dir of ['.agents','.codex','.dsh']){
  const d=path.join(where,dir,'skills','fix-cart')
  await mkdir(d,{recursive:true})
  await writeFile(path.join(d,'SKILL.md'),'---\nname: fix-cart\ndescription: bugfix\n---\n'+(where===root?'PROJECT':'GLOBAL')+dir)
}
git('add','.agents','.codex','.dsh')
git('-c','user.name=Demo','-c','user.email=demo@localhost','commit','-m','skills')
const s=await serve(root,spec=>({
  childId:'demo',name:'demo',dispose:async()=>{},
  result:(async()=>{
    if(spec.outputSchema.properties.brief)return {structured:{brief:'购物车演示'}}
    assert.notEqual(spec.cwd,root)
    assert.ok(spec.prompt[0].text.includes('GLOBAL.codex'))
    assert.ok(!spec.prompt[0].text.includes('PROJECT.agents'))
    assert.ok(spec.prompt[0].text.includes('PROJECT.codex'))
    assert.ok(spec.prompt[0].text.includes('空购物车'))
    await writeFile(path.join(spec.cwd,'cart.js'),'export function total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0)\n}\n')
    return {structured:{status:'fixed',cause:'取第一件商品时没有判断列表是否为空。',change:'累加商品价格，初值设为 0。',summary:'修正空购物车总价',verification:'未验证',detail:'空列表总价为 0。',files:['cart.js']}}
  })()
}))
let browser,page
try{
  assert.equal((await fetch(new URL('/',s.url))).status,403)
  assert.equal((await fetch(s.url+'project',{headers:{origin:'https://example.org'}})).status,403)
  browser=await chromium.launch({channel:'msedge',headless:true,env:edgeEnv})
  page=await browser.newPage({viewport:{width:1360,height:850}})
  page.on('pageerror',e=>console.log('Error',e))
  page.on('console',m=>{if(m.type()==='error')console.log(m.text())})
  page.on('dialog',dialog=>dialog.accept())
  page.setDefaultTimeout(6500)
  await page.goto(s.url)
  const btn=name=>page.getByRole('button',{name,exact:true}).first()
  const shot=name=>page.screenshot({path:'build/'+name+'.png'})
  await btn('保存设置').waitFor()
  await btn('选择缺陷修复技能').click()
  const boxes=page.locator('.skill-options input')
  const all=page.getByLabel('使用全部skill')
  assert.equal(await boxes.count(),4)
  await boxes.nth(0).uncheck()
  await boxes.nth(1).check()
  await boxes.nth(3).check()
  await shot('picker')
  await all.check()
  assert.equal(await page.locator('.skill-options :checked').count(),4)
  await btn('完成选择').click()
  await shot('all')
  await btn('保存设置').click()
  await btn('保存设置').waitFor({state:'hidden'})
  await page.reload()
  await btn('设置').click()
  assert.ok(await all.isChecked())
  await all.uncheck()
  await btn('选择缺陷修复技能').click()
  assert.equal(await page.locator('.skill-options :checked').count(),2)
  await btn('完成选择').click()
  await shot('settings')
  await btn('保存设置').click()
  await btn('保存设置').waitFor({state:'hidden'})
  await page.locator('input[type=file][accept*="csv"]').first().setInputFiles('desktop/示例缺陷.csv')
  await page.getByText('空购物车结算报错',{exact:true}).first().waitFor()
  await shot('list')
  console.log((await page.locator('body').innerText()).slice(0,900))
  await page.getByText('修复',{exact:true}).first().click()

  await btn('合并 bug-fix 分支到基线分支').waitFor()
  assert.equal(await readFile(path.join(root,'cart.js'),'utf8'),before)
  await shot('done')
  await page.getByText('展开',{exact:true}).first().click()
  await shot('expanded')
  await page.getByText('cart.js',{exact:true}).first().click()
  await page.locator('.pane-1 .changed').first().waitFor()
  assert.equal(await page.locator('.pane-1 .changed').count(),3)
  assert.equal(await page.locator('.pane-0 .gap').count(),2)
  const positions=()=>page.locator('.pane').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().toJSON()))
  let [a,b]=await positions()
  assert.ok(a.x<b.x && a.y===b.y)
  await shot('side')
  await btn('上下比对').click()
  await page.waitForTimeout(130)
  ;[a,b]=await positions()
  assert.ok(a.x===b.x && a.y<b.y)
  await shot('stack')
  await page.keyboard.press('Escape')
  await page.reload()
  await page.getByText('展开',{exact:true}).first().click()
  await page.getByText('cart.js',{exact:true}).first().click()
  await page.locator('.compare.stack').waitFor()
  await btn('左右比对').click()
  await page.locator('.compare.side').waitFor()
  console.log('PASS views, preference, 4 skill sources')
  await page.keyboard.press('Escape')
  await btn('合并 bug-fix 分支到基线分支').click()
  await page.waitForTimeout(500)
  console.log((await page.locator('body').innerText()).slice(0,850))
  await page.getByText('已把 bug-fix 分支合并到基线分支',{exact:false}).first().waitFor()
  await shot('merged')
  assert.match(await readFile(path.join(root,'cart.js'),'utf8'),/reduce/)
  assert.equal(git('status','--porcelain'),'')
  assert.ok(git('branch','--list','bugfix/bug-user'))
  console.log('PASS',git('log','-1','--oneline'))
}catch(e){
  if(page){console.log((await page.locator('body').innerText()).slice(0,1500));await page.screenshot({path:'build/error.png'})}
  console.error(e);process.exitCode=1
}finally{
  await browser?.close()
  console.log(await (await fetch(s.url+'shutdown',{method:'POST'})).text())
}





