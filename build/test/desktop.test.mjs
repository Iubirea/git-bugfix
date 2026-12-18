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
             supportedReasoningEfforts:[{reasoningEffort:'high',description:'private'},'low','high',null,'invalid','ultra']}]}:
           {data:[{model:'first',isDefault:true,reasoningEfforts:['medium',{effort:'xhigh'}],defaultReasoningEffort:'bogus'},{model:'hidden',hidden:true}],nextCursor:'more'}
         console.log(JSON.stringify({id,result}))
       })`],opts)
   }
   syncBuiltinESMExports()
   assert.deepEqual(await listCodexModels(process.cwd()),{defaultModel:'second',defaultReasoningEffort:'high',models:[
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
  })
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
 assert.equal(result.structured.options.sandbox,'workspace-write')
 assert.equal(result.structured.options.approvalPolicy,'never')
})
