import test from 'node:test'
import assert from 'node:assert/strict'
import cp from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {readFileSync} from 'node:fs'
import {mkdir,writeFile} from 'node:fs/promises'
import path from 'node:path'
import {makeTempRepo} from './helpers.mjs'
import {serve} from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import {startActivation,listCodexModels,cliEnv} from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/codex.js'

test('只读问答通过 codex exec 续聊并记录公开消息',async()=>{
 const spawn=cp.spawn
 const id='01a283be-4466-70b1-8874-018c1658b8be'
 try {
   const events=[]
   cp.spawn=(bin,args,opts)=>{
     assert.equal(args[0],'exec')
     assert.ok(args.includes('--json'))
     assert.ok(!args.includes('--ephemeral'))
     assert.ok(args.includes('read-only'))
     assert.deepEqual(args.slice(-3),['resume',id,'-'])
     return spawn(process.execPath,['-e',[
       "const batch=[]",
       "const emit=item=>batch.push(JSON.stringify({type:'item.completed',item}))",
       "batch.push(JSON.stringify({type:'thread.started',thread_id:process.argv[1]}))",
       "emit({type:'reasoning',text:'private'})",
       "batch.push(JSON.stringify({type:'item.started',item:{id:'cmd',type:'command_execution',command:'git status'}}))",
       "emit({id:'cmd',type:'command_execution',exit_code:0,aggregated_output:'private'})",
       "emit({type:'agent_message',text:process.argv[2]})",
       "process.stdout.write(batch.join('\\n')+'\\n')",
       "process.stdin.resume()",
     ].join('\n'),id,JSON.stringify({reply:'收到'})],opts)
   }
   syncBuiltinESMExports()
   const task=startActivation({cwd:process.cwd(),prompt:[{text:'测试消息'}],
     outputSchema:{properties:{reply:{}}},
     conversation:{id:'a',threadId:id,title:'缺陷修复 #783',onThread:async id=>{await new Promise(resolve=>setImmediate(resolve));events.push(['thread',id])}},
     onMessage:(role,text,id)=>events.push([role,text,id])})
   const result=await task.result
   await task.dispose()
   assert.equal(result.stopReason,'completed',result.diagnostic)
   assert.deepEqual(events.map(row=>row[0]),['cli','prompt','thread','tool','system','tool-end','assistant'])
   assert.equal(events[3][2],'cmd')
   assert.equal(events[5][2],'cmd')
   assert.match(events[1][1],/测试消息/)
   assert.equal(events[2][1],id)
   assert.ok(!JSON.stringify(events).includes('private'))
 }finally{cp.spawn=spawn;syncBuiltinESMExports()}
})

test('Windows 独立 CLI 使用自身的沙箱，桌面运行时和父进程保持原设置',{skip:process.platform!=='win32'},()=>{
 const old=process.env.CODEX_WINDOWS_REGISTERED_CORE
 try{
   process.env.CODEX_WINDOWS_REGISTERED_CORE='1'
   const standalone=cliEnv('C:/tools/npm/codex.exe')
   assert.equal(standalone.CODEX_WINDOWS_REGISTERED_CORE,undefined)
   assert.equal(standalone.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY,process.env.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY)
   assert.equal(cliEnv('C:/Program Files/WindowsApps/OpenAI.Codex/app/resources/codex.exe').CODEX_WINDOWS_REGISTERED_CORE,'1')
   assert.equal(process.env.CODEX_WINDOWS_REGISTERED_CORE,'1')
 }finally{
   if(old===undefined)delete process.env.CODEX_WINDOWS_REGISTERED_CORE
   else process.env.CODEX_WINDOWS_REGISTERED_CORE=old
 }
})
test('CLI 接口使用标准输入、受限沙箱和严格结果结构，模拟模型进程',async()=>{
 const spawn=cp.spawn
 let tested=0
 try{
   cp.spawn=(bin,args,opts)=>{
     assert.equal(args[0],'exec')
     assert.equal(opts.env.CODEX_HOME,path.resolve(process.env.CODEX_HOME || path.join(process.env.USERPROFILE || process.env.HOME,'.codex')))
     const effort=args.findIndex(arg=>arg.startsWith('model_reasoning_effort='))
     if(tested===1)assert.deepEqual(args.slice(effort-1,effort+1),['-c','model_reasoning_effort="xhigh"'])
     else assert.equal(effort,-1)
     if(!tested)assert.equal(args.includes('--model'),false)
     else assert.deepEqual(args.slice(args.indexOf('--model'),args.indexOf('--model')+2),['--model','demo-model'])
     assert.equal(args.at(-1),'-')
     assert.ok(args.includes('workspace-write'))
     assert.ok(args.includes('sandbox_workspace_write.network_access=false'))
     assert.ok(!args.includes('--dangerously-bypass-approvals-and-sandbox'))
     if(process.platform==='win32')assert.equal(opts.env.CODEX_WINDOWS_REGISTERED_CORE,cliEnv(bin).CODEX_WINDOWS_REGISTERED_CORE)
     const schema=JSON.parse(readFileSync(args[args.indexOf('--output-schema')+1],'utf8'))
     assert.deepEqual(schema.required,['status','detail'])
     tested++
     return spawn(process.execPath,['-e',`let text='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>text+=s);process.stdin.on('end',()=>require('fs').writeFileSync(process.argv[1],JSON.stringify({status:'fixed',detail:text})))`,args[args.indexOf('--output-last-message')+1]],opts)
   }
   syncBuiltinESMExports()
   const a=startActivation({cwd:process.cwd(),prompt:[{text:'中文测试 &'}],outputSchema:{properties:{status:{},detail:{}}}})
   const result=await a.result
   assert.equal(tested,1,result.diagnostic)
   assert.match(result.structured.detail,/中文测试 &/)
   await a.dispose()
   const other=startActivation({cwd:process.cwd(),codexModel:'demo-model',codexReasoningEffort:'xhigh',prompt:[{text:'test'}],outputSchema:{properties:{status:{},detail:{}}}})
   assert.equal((await other.result).stopReason,'completed')
   assert.equal(tested,2)
   await other.dispose()
   const invalid=startActivation({cwd:process.cwd(),codexModel:'demo-model',codexReasoningEffort:'high" --bad',
     prompt:[{text:'test'}],outputSchema:{properties:{status:{},detail:{}}}})
   assert.equal((await invalid.result).stopReason,'completed')
   assert.equal(tested,3)
   await invalid.dispose()
 }finally{cp.spawn=spawn;syncBuiltinESMExports()}
})
test('读取 CLI 分页目录，过滤隐藏项和私密字段，优先配置文件中的模型',async()=>{
 const spawn=cp.spawn
 try{
   cp.spawn=(bin,args,opts)=>{
     assert.equal(args[0],'app-server')
     assert.ok(opts.env.CODEX_HOME)
     return spawn(process.execPath,['-e',`
       require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
         const {id,method,params}=JSON.parse(line)
         if(!id)return
         let result={}
         if(method==='account/read')result={account:{email:'private'}}
         if(method==='config/read')result={config:{model:'second',model_reasoning_effort:'high',secret:'private'}}
         if(method==='model/list')result=params.cursor?
           {data:[{id:'item2',model:'second',displayName:'模型二',defaultReasoningEffort:'low',
             supportedReasoningEfforts:[{reasoningEffort:'high',description:'深入分析'},'low','high',null,'invalid','ultra']}]}:
           {data:[{model:'first',isDefault:true,reasoningEfforts:['medium',{effort:'xhigh'}],defaultReasoningEffort:'bogus'},{model:'hidden',hidden:true}],nextCursor:'more'}
         console.log(JSON.stringify({id,result}))
       })`],opts)
   }
   syncBuiltinESMExports()
   const {models,defaultModel,defaultReasoningEffort,accessOptions}=await listCodexModels(process.cwd())
   assert.deepEqual(accessOptions,['read','request','auto','full'])
   assert.equal(models[1].effortDescriptions.high,'深入分析')
   assert.deepEqual({models:models.map(({effortDescriptions,description,serviceTiers,...model})=>model),defaultModel,defaultReasoningEffort},{defaultModel:'second',defaultReasoningEffort:'high',models:[
     {id:'first',name:'first',supportedReasoningEfforts:['medium','xhigh']},
     {id:'second',name:'模型二',supportedReasoningEfforts:['low','high','ultra'],defaultReasoningEffort:'low'},
   ]})
 }finally{cp.spawn=spawn;syncBuiltinESMExports()}
})
test('使用全部技能传递项目与全局目录，重启后保留组合',async()=>{
 const repo=await makeTempRepo()
 let url,seen
 const run=async()=>{
  const s=await serve(repo.root,spec=>{
    if(!spec.outputSchema.properties.brief)seen=spec.prompt[0].text
    return {result:Promise.resolve({structured:spec.outputSchema.properties.brief?{brief:'测试'}:{status:'needs_confirmation',detail:'补充'}}),dispose:async()=>{}}
  },{globalConfigDir:path.join(repo.root,'.git','desktop-settings')})
  url=s.url
 }
 const api=async(name,body)=>{
  const res=await fetch(url+'api/git-bugfix/'+name,body?{method:'POST',body:JSON.stringify(body)}:{})
  const data=await res.json()
  assert.equal(res.status,200,data.error)
  return data.state
 }
 const stop=async()=>{await fetch(url+'shutdown',{method:'POST'});await new Promise(r=>setTimeout(r,300))}
 try{
  const d=path.join(repo.root,'.codex','skills','x')
  await mkdir(d,{recursive:true})
  const file=path.join(d,'SKILL.md')
  await writeFile(file,'---\nname: project-task\n---\nSAMPLE BODY')
  await run()
  const initial=await api('state')
  await api('settings',{baseBranch:initial.repo.branch,skillPaths:[file],useAllSkills:true})
  await stop()
  await run()
  const state=await api('import-text',{content:'工作台测试'})
  assert.equal(state.settings.useAllSkills,true)
  assert.deepEqual(state.settings.skillPaths,[file])
  await api('fix',{key:state.bugs[0].key})
  for(let i=0;i<25;i++){
   if((await api('state')).counts.question)break
   await new Promise(r=>setTimeout(r,250))
  }
  assert.ok(seen.includes('project-task'))
  assert.ok(seen.includes('global-agents')&&seen.includes('global-codex'))
  assert.ok(!seen.includes('SAMPLE BODY'))
 }finally{if(url)await stop();await repo.dispose()}
})

test('列表修复创建持久客户端会话，命名失败不影响受限修复',async t=>{
 const spawn=cp.spawn
 cp.spawn=(bin,args,opts)=>{
   assert.equal(args[0],'app-server')
   return spawn(process.execPath,['-e',`
     const emit=value=>console.log(JSON.stringify(value))
     const threadId='test'
     let options
     require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
       const {id,method,params}=JSON.parse(line)
       if(method==='initialize'||method==='turn/start')emit({id,result:{}})
       if(method==='thread/start'){
         options=params
         emit({id,result:{...params,thread:{id:threadId},sandbox:{type:'workspaceWrite',networkAccess:false}}})
       }
       if(method==='thread/name/set'){
         emit({id,error:{code:-1,message:'unsupported'}})
         const text=JSON.stringify({status:'fixed',options,title:params.name})
         emit({method:'item/completed',params:{threadId,item:{type:'agentMessage',text}}})
         emit({method:'turn/completed',params:{threadId,turn:{status:'completed'}}})
       }
     })
   `],opts)
 }
 syncBuiltinESMExports()
 t.after(()=>{cp.spawn=spawn;syncBuiltinESMExports()})
 let saved
 const task=startActivation({cwd:process.cwd(),signal:AbortSignal.timeout(5000),prompt:[{text:'测试'}],
   outputSchema:{properties:{status:{}}},conversation:{title:'缺陷修复 #523',onThread:id=>{saved=id}}})
 const result=await task.result
 assert.equal(result.stopReason,'completed',result.diagnostic)
 assert.equal(saved,'test')
 assert.equal(result.structured.title,'缺陷修复 #523')
 assert.equal(result.structured.options.ephemeral,false)
 assert.equal(result.structured.options.sandbox,undefined)
 assert.equal(result.structured.options.approvalPolicy,undefined)
})

test('点击修复、继续修复、重新修复立即返回 preparing 状态以触发界面刷新和轮询',async()=>{
 const repo=await makeTempRepo()
 const globalConfigDir=await makeTempRepo()
 let url
 const api=async(name,body)=>{
  const res=await fetch(url+'api/git-bugfix/'+name,body?{method:'POST',body:JSON.stringify(body)}:{})
  const data=await res.json()
  assert.equal(res.status,200,data.error)
  return data.state
 }
 const waitForStatus=async(key,expected)=>{
  for(let i=0;i<40;i++){
   const state=await api('state')
   const bug=state.bugs.find(item=>item.key===key)
   if(bug?.fix.status===expected&&!state.batch.activeKeys.includes(key))return state
   await new Promise(r=>setTimeout(r,150))
  }
  throw new Error('timeout waiting for status '+expected)
 }
 try{
  const s=await serve(repo.root,spec=>({
   result:Promise.resolve({structured:spec.outputSchema.properties.brief?{brief:'测试'}:{status:'needs_confirmation',detail:'请补充复现步骤'}}),
   dispose:async()=>{},
  }),{globalConfigDir:globalConfigDir.root})
  url=s.url
  const initial=await api('state')
  await api('settings',{baseBranch:initial.repo.branch})
  const imported=await api('import-text',{content:'点击修复后状态未刷新回归测试'})
  const key=imported.bugs[0].key

  const fixedState=await api('fix',{key})
  assert.equal(fixedState.bugs[0].fix.status,'preparing')
  assert.equal(fixedState.counts.preparing,1)
  assert.ok(fixedState.batch.activeKeys.includes(key))
  await waitForStatus(key,'question')

  const continuedState=await api('continue',{key,guidance:'补充复现步骤'})
  assert.equal(continuedState.bugs[0].fix.status,'preparing')
  assert.equal(continuedState.counts.preparing,1)
  await waitForStatus(key,'question')

  const retriedState=await api('retry',{key})
  assert.equal(retriedState.bugs[0].fix.status,'preparing')
  assert.equal(retriedState.counts.preparing,1)
  assert.notEqual(retriedState.bugs[0].conversationId,imported.bugs[0].conversationId)
  assert.ok(retriedState.batch.activeKeys.includes(key))
  await waitForStatus(key,'question')
  const discarded=await api('discard',{key})
  assert.equal(discarded.counts.idle,1)
  assert.notEqual(discarded.bugs[0].conversationId,retriedState.bugs[0].conversationId)
  await api('fix',{key})
  const stopping=await api('stop',{key})
  assert.ok(stopping.batch.stoppingKeys.includes(key) || stopping.counts.stopped===1)
  const stopped=await waitForStatus(key,'stopped')
  assert.equal(stopped.counts.stopped,1)
  const resolved=await api('mark-fixed',{key})
  assert.equal(resolved.counts.resolved,1)
  assert.equal((await api('delete',{key})).bugs.length,0)
 }finally{
  if(url){await fetch(url+'shutdown',{method:'POST'});await new Promise(r=>setTimeout(r,200))}
  await globalConfigDir.dispose()
  await repo.dispose()
 }
})

test('卡片操作无需刷新，取消保留原会话，应用失败刷新待应用状态，成功显示基线 SHA', { skip: process.platform !== 'win32' }, async () => {
  const { chromium } = await import('playwright-core')
  const repo = await makeTempRepo()
  let session, browser, emit
  try {
    session = await serve(repo.root, spec => ({
      dispose: async () => {},
      result: (async () => {
        if (spec.outputSchema.properties.brief) return { structured: { brief: '示例' } }
        if (emit) {
          emit = spec.onMessage
          emit('assistant', '正在核对报表入口')
          for (const id of ['1', '2', '3']) {
            emit('tool', 'git status ' + id, id, { kind: 'command' })
            emit('tool-end', '', id, { status: 'completed' })
          }
          return new Promise(resolve => spec.signal.addEventListener('abort', () => resolve({ stopReason: 'aborted' })))
        }
        emit = spec.onMessage
        await writeFile(path.join(spec.cwd, 'card.txt'), spec.conversation.id)
        return { structured: { status: 'fixed', summary: '修复卡片', detail: '旧的对话回复' } }
      })(),
    }), { globalConfigDir: path.join(repo.root, '.git', 'ui-settings') })
    const api = async (name, body) => {
      const response = await fetch(session.url + 'api/git-bugfix/' + name,
        body ? { method: 'POST', body: JSON.stringify(body) } : {})
      const data = await response.json()
      assert.equal(data.ok, true, data.error)
      return data.state
    }
    await api('settings', { baseBranch: 'main', autoApply: false })
    const [bug] = (await api('import-text', { title: '卡片刷新' })).bugs
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/api/git-bugfix/models', route => route.fulfill({ json: { ok: true, models: [] } }))
    await page.goto(session.url)
    const card = page.locator('.bf-bug')
    const click = label => card.locator('.bf-bug-actions').getByText(label, { exact: true }).click()
    const status = label => card.locator('.bf-badge').getByText(label, { exact: true }).waitFor()
    const applyWithProgress = async (routeName, label, clickApply) => {
      let resume
      const hold = new Promise(resolve => { resume = resolve })
      await page.route(`**/api/git-bugfix/${routeName}`, async route => {
        await hold
        await route.continue()
      }, { times: 1 })
      const modal = page.getByRole('dialog', { name: label })
      try {
        await clickApply()
        assert.equal(await modal.getByRole('status').textContent(), label)
        const spinner = modal.locator('.bf-loading-spinner')
        await spinner.waitFor()
        assert.equal(await spinner.evaluate(element => getComputedStyle(element).animationName), 'bf-spin')
        assert.equal(await modal.evaluate(dialog => dialog.matches(':modal')), true)
        assert.equal(await modal.evaluate(dialog => getComputedStyle(dialog, '::backdrop').backgroundColor), 'rgba(226, 232, 240, 0.58)')
        const bounds = await modal.boundingBox()
        assert.ok(bounds && Math.abs(bounds.y - (page.viewportSize().height - bounds.height) / 2) < 2)
        assert.ok(bounds.height < 64)
        await page.keyboard.press('Escape')
        assert.equal(await modal.isVisible(), true)
      } finally {
        resume()
      }
      await modal.waitFor({ state: 'hidden' })
    }
    await click('修复')
    await page.locator('.bf-count--running').waitFor()
    await status('修复完成')
    await click('重新修复')
    await card.getByText(/清空对话详情/).waitFor()
    await click('取消')
    assert.equal((await api('state')).bugs[0].conversationId, bug.conversationId)
    await click('对话详情')
    await page.getByRole('log').getByText(/旧的对话回复/).first().waitFor()
    await page.getByText('返回缺陷列表').click()
    await writeFile(path.join(repo.root, 'README.md'), '未提交')
    await applyWithProgress('merge', '正在应用到基线分支…', () => click('应用到基线分支'))
    await status('待应用')
    await page.locator('.bf-count--pending').waitFor()
    await writeFile(path.join(repo.root, 'README.md'), '# fixture\n')
    await applyWithProgress('apply-all', '正在批量应用到基线分支…', () =>
      page.getByRole('button', { name: '全部应用到基线分支 (1)', exact: true }).click())
    await status('已本地提交')
    const merged = (await api('state')).bugs[0].fix
    await card.getByText('main · ' + merged.appliedCommitSha.slice(0, 8)).waitFor()
    await card.locator('.bf-bug-toggle').click()
    await click('重新修复')
    await click('确认重新修复')
    await page.locator('.bf-count--running').waitFor()
    await click('对话详情')
    const log = page.getByRole('log')
    await log.getByText(/正在核对报表入口/).waitFor()
    await page.getByText('返回缺陷列表').click()
    await click('停止修复')
    await status('已停止')
    await click('对话详情')
    await log.getByText(/修复已被停止/).first().waitFor()
    const stopped = (await api('state')).bugs[0]
    const history = async (conversationId, cursor = '') => {
      const query = new URLSearchParams({ key: bug.key, conversationId, cursor })
      return (await fetch(session.url + 'api/git-bugfix/conversation?' + query)).json()
    }
    const previous = await history(stopped.conversationId)
    assert.equal(previous.messages.filter(item => item.role === 'step').length, 3)
    await page.getByText('返回缺陷列表').click()
    await click('丢弃修复')
    await click('确认丢弃')
    await status('待修复')
    await click('对话详情')
    await page.getByText(/告诉 AI 要修改什么/).waitFor()
    emit('assistant', '迟到的旧回复')
    const current = (await api('state')).bugs[0]
    assert.notEqual(current.conversationId, stopped.conversationId)
    assert.equal((await history(stopped.conversationId)).code, 'unknown-bug')
    assert.deepEqual((await history(current.conversationId, previous.version)).messages, [])
    assert.doesNotMatch(await log.innerText(), /旧的对话回复|缺陷已变更|报表入口|修复已被停止|命令|迟到/)
    await page.reload()
    await click('对话详情')
    await log.getByText(/告诉 AI 要修改什么/).waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await browser?.close()
    if (session) await fetch(session.url + 'shutdown', { method: 'POST' })
    await repo.dispose()
  }
})
