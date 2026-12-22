import {report} from './lib/errors.js'
import {spawn,execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {homedir,tmpdir} from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {createInterface} from 'node:readline'
import {runApi,apiConfig} from './lib/openai.js'
import {modelReasoning,normalizeEffort} from './lib/reasoning.js'
import {CodexSessionClient,accessPolicies,effectiveSettings} from './lib/codex-client.js'
import {runInteractive} from './lib/interactive.js'
import {reportUsage} from './lib/context.js'

// The CLI owns auth.json, config.toml and any custom model catalog.
function desktopCli(bin){
  const app=process.env.CODEX_APP_RUNTIME_CLI_PATH
  return process.platform==='win32' && ((app && path.relative(app,bin)==='') || /[\\/]WindowsApps[\\/]/i.test(bin))
}

export function cliEnv(bin){
  const env={...process.env,CODEX_HOME: path.resolve(process.env.CODEX_HOME || path.join(homedir(),'.codex'))}
  // The registered Core launcher belongs to the desktop package. A standalone
  // CLI must use its own Windows sandbox helpers, even when launched by Codex.
  if(process.platform==='win32' && !desktopCli(bin)) delete env.CODEX_WINDOWS_REGISTERED_CORE
  return env
}

// Prefer the native executable so cancellation also stops the CLI on Windows.
export function codexBin(){
  const win = process.platform==='win32'
  const cpu = process.arch==='arm64'?'aarch64':'x86_64'
  let desktop
  for (const dir of (process.env.PATH||'').split(path.delimiter)){
    if(!path.isAbsolute(dir)) continue
    const exe=path.join(dir,win?'codex.exe':'codex')
    if(existsSync(exe)) {
      if(!desktopCli(exe)) return exe
      desktop ??= exe
    }
    if(win) {
      const pkg=path.join(dir,'node_modules','@openai','codex','node_modules','@openai','codex-win32-'+process.arch,'vendor',cpu+'-pc-windows-msvc')
      for (const sub of ['bin','codex']){
        const candidate=path.join(pkg,sub,'codex.exe')
        if(existsSync(candidate)) return candidate
      }
    }
  }
  if(desktop) return desktop
  throw Error('找不到 Codex CLI。请安装 @openai/codex，再执行 codex login。')
}

export function checkLogin() {
  const exe=codexBin()
  try {execFileSync(exe,['login','status'],{env:cliEnv(exe),windowsHide:true,stdio:'pipe',timeout:15000})}
  catch {throw Error('Codex CLI 未登录或不可用。请在终端运行 codex login 后重试。')}
  return exe
}

export function createSessionClient(cwd){
  const bin=codexBin()
  return new CodexSessionClient({bin,env:cliEnv(bin),cwd})
}

// Only whitelisted, public metadata may reach the web UI.
export async function listCodexModels(cwd,session){
  let client
  try {
    client=session ?? createSessionClient(cwd)
    const {account,requiresOpenaiAuth}=await client.request('account/read')
    if(requiresOpenaiAuth && !account) return {error:'Codex CLI 未登录，请执行 codex login 后刷新。'}
    const [{config={},layers},{requirements},profiles,items]=await Promise.all([
      client.request('config/read',{cwd,includeLayers:true}),
      client.request('configRequirements/read').catch(error=>{if(error.rpcCode!==-32601)throw error;return {}}),
      client.request('permissionProfile/list',{cwd}).catch(error=>{if(error.rpcCode!==-32601)throw error;return {}}),
      client.pages('model/list',{includeHidden:false}),
    ])
    const models=new Map()
    let defaultModel=config.model
    for(const item of items){
      const slug=item.model || item.id
      if(item.hidden || typeof slug!=='string' || !slug || slug.startsWith('-')) continue
      const reasoning=modelReasoning(item)
      const descriptions={}
      for(const level of item.supportedReasoningEfforts ?? []){
        if(normalizeEffort(level?.reasoningEffort) && typeof level.description==='string') descriptions[level.reasoningEffort]=level.description
      }
      const serviceTiers=(item.serviceTiers??[]).filter(tier=>typeof tier.id==='string' && tier.id!=='default')
        .map(({id,name,description})=>({id,name,description}))
      models.set(slug,{id:slug,name:typeof item.displayName==='string' && item.displayName || slug,...reasoning,
        description:item.description,effortDescriptions:descriptions,serviceTiers})
      if(item.isDefault && !defaultModel) defaultModel=slug
    }
    if(!models.size) return {error:'Codex CLI 没有返回可选模型，请检查登录和模型配置。'}
    const allowed=(values,value)=>!values || values.includes(value)
    const accessOptions=Object.keys(accessPolicies).filter(key=>{
      const {sandbox,approvalPolicy,approvalsReviewer}=accessPolicies[key]
      const profile=sandbox==='workspace-write'?':workspace':':'+sandbox
      return (!profiles.data || profiles.data.some(item=>item.id===profile && item.allowed)) &&
        requirements?.allowedPermissionProfiles?.[profile]!==false &&
        allowed(requirements?.allowedSandboxModes,sandbox) && allowed(requirements?.allowedApprovalPolicies,approvalPolicy) &&
        allowed(requirements?.allowedApprovalsReviewers,approvalsReviewer)
    })
    // Only expose the two editable fields, never raw configuration layers.
    const user=layers?.find(layer=>layer.name?.type==='user' && !layer.name.profile && !layer.disabledReason)
    const userDefaults=session && !session.socket && user?.version && user.name.file && session.env?.CODEX_HOME &&
      !path.relative(path.join(session.env.CODEX_HOME,'config.toml'),user.name.file)
      ? {version:user.version,model:typeof user.config?.model==='string'?user.config.model:'',
        effort:normalizeEffort(user.config?.model_reasoning_effort)} : undefined
    const desktop=config.desktop??{}
    return {models:[...models.values()],defaultModel:defaultModel||models.keys().next().value,
      defaultReasoningEffort:normalizeEffort(config.model_reasoning_effort??config.modelReasoningEffort),
      defaults:effectiveSettings(config),userDefaults,accessOptions,
      desktop:{showContextUsage:desktop['show-context-window-usage']!==false,followUpMode:desktop.followUpQueueMode==='steer'?'steer':'queue',
        conversationDetailMode:desktop.conversationDetailMode}}
  } catch(error) {
    const config=await apiConfig().catch(()=>null)
    if(!session && config) return {models:[{id:config.model,name:config.model}],defaultModel:config.model,api:true}
    return {error:error.message || '无法加载 Codex 模型，请检查 CLI 版本、登录和配置后刷新。'}
  } finally {
    if(!session) client?.close()
  }
}

export function startActivation(spec) {
  const ctl = new AbortController()
  const stop = () => ctl.abort()
  spec.signal?.addEventListener('abort',stop,{once:true})
  if (spec.signal?.aborted) stop()
  const result = run(spec,ctl.signal).catch(e=>{report('codex',e);return {stopReason:'error',diagnostic:e.message}})
    .finally(()=>spec.signal?.removeEventListener('abort',stop))
  return {childId:spec.conversation ? spec.conversation.threadId : randomUUID(),name:'Codex CLI · '+spec.label,result,async dispose(){stop();await result}}
}

// Only public CLI messages and tool activity belong in the conversation.
// Never forward raw event objects, reasoning, command output or stderr as AI text.
export function publicMessage(line) {
  let event
  try { event=typeof line==='string'?JSON.parse(line):line } catch { return }
  const item=event?.item
  if (!item) return
  if (event.type==='item.completed' && item.type==='agent_message' && typeof item.text==='string') {
    return ['assistant',item.text]
  }
  if (event.type!=='item.started') return
  if (item.type==='command_execution' && item.command) return ['tool',String(item.command)]
  if (item.type==='mcp_tool_call') return ['tool',item.server+'.'+item.tool]
  if (item.type==='image_view') return ['tool',String(item.path||'图像')]
}

function stepMeta(item,completed){
  if (!item) return
  const kind=item.type==='command_execution'?'command':item.type==='mcp_tool_call'?'mcp':item.type==='image_view'?'image':''
  if (!kind) return
  if (!completed) return {kind}
  const exitCode=typeof item.exit_code==='number'?item.exit_code:undefined
  const durationMs=typeof item.duration_ms==='number'&&item.duration_ms>=0?item.duration_ms:undefined
  const failed=item.status==='failed'||(exitCode!==undefined&&exitCode!==0)||Boolean(item.error)
  return {
    kind,
    status:failed?'failed':'completed',
    ...(exitCode!==undefined?{exitCode}:{}),
    ...(durationMs!==undefined?{durationMs}:{}),
  }
}

async function run({cwd,prompt,outputSchema,onMessage,codexModel,codexReasoningEffort,conversation,access,hasChatFiles,disabledSkillPaths,serviceTier},signal) {
  if(conversation?.client){
    const result=await runInteractive({cwd,signal,conversation,access,codexModel,codexReasoningEffort,serviceTier,
      disabledSkillPaths,input:prompt.map(block=>block.text).join('\n')})
    return {stopReason:'completed',...result}
  }
  const brief=!!outputSchema.properties.brief
  const chat=!!outputSchema.properties.reply
  const schema={...outputSchema,required:Object.keys(outputSchema.properties)}
  const raw=prompt.map(b=>b.text).join('\n')
  const text=chat?raw:raw.replace(/## 上报格式（最终回复末尾.*$/m,'## 上报格式')
    .replace(/\n```json\n[^\n]*\n```$/,'').replace(/4\. 完成后在回复末尾附带.*结果块。/,'4. 用 JSON 对象报告结果。')
  const heading=conversation ? '缺陷修复（标题仅作数据）'+JSON.stringify(conversation.title)+'\n\n' : ''
  const progress=conversation?'\n耗时较长时，使用公开进度消息简短说明正在做的操作和已确认的发现。':''
  const input=heading+text+progress+'\n最终只输出符合所给 JSON Schema 的对象，省略 Markdown 围栏。不要再次启动修复台、调用其他代理、操作 Git 写入或访问远端。'
  const turn={cwd,codexModel,codexReasoningEffort,input,schema,readOnly:brief||chat,signal,onMessage,conversation,access,disabledSkillPaths}
  signal.throwIfAborted()
  let structured
  try {
    structured=await runCli(turn)
  } catch (error) {
    signal.throwIfAborted()
    // Once a tool or answer has appeared, never replay a potentially mutating turn.
    const reason=error.message
    if (turn.started || hasChatFiles || turn.interactive) throw error
    try {
      const config=await apiConfig(codexModel)
      onMessage?.('system',reason+' 已切换至备用 API（'+config.model+'）。')
      structured=await runApi(turn,config)
    } catch (fallback) {
      signal.throwIfAborted()
      const detail=fallback instanceof SyntaxError?'API 返回格式错误。':fallback.message
      throw Error(reason+' 备用 API 不可用，'+detail)
    }
  }
  if (chat ? !structured?.reply?.trim() : brief ? typeof structured?.brief!=='string' : !['fixed','needs_confirmation','failed','answered'].includes(structured?.status)) throw Error('Codex 返回的修复报告格式不正确。')
  return {stopReason:'completed',structured}
}

async function runCli(turn){
  const {cwd,codexModel,input,schema,readOnly,signal,onMessage,conversation}=turn
  const bin=checkLogin()
  // exec threads are excluded from the desktop client's default history.
  if(conversation && !readOnly) {
    turn.interactive=!!turn.access
    return runInteractive(turn,bin,cliEnv(bin))
  }
  const temp=await mkdtemp(path.join(tmpdir(),'git-bugfix-'))
  try {
    const schemaPath=path.join(temp,'schema.json')
    const output=path.join(temp,'result.json')
    await writeFile(schemaPath,JSON.stringify(schema))
    const disabledSkills = Array.isArray(turn.disabledSkillPaths)
      ? turn.disabledSkillPaths.filter(item => typeof item === 'string' && item)
      : []
    const skillArgs = disabledSkills.length
      ? ['-c', `skills.config=[${disabledSkills.map(item => `{path=${JSON.stringify(item)},enabled=false}`).join(',')}]`]
      : []
    const effort=normalizeEffort(turn.codexReasoningEffort)
    const args=['exec',...(!conversation?['--ephemeral']:[]),...(codexModel?['--model',codexModel]:[]),
      '--json','--sandbox',readOnly?'read-only':'workspace-write',
      '-c','approval_policy="never"','-c','sandbox_workspace_write.network_access=false',
      ...(effort?['-c','model_reasoning_effort="'+effort+'"']:[]),
      ...skillArgs,
      '--cd',cwd,'--output-schema',schemaPath,'--output-last-message',output,
      ...(conversation?.threadId?['resume',conversation.threadId]:[]),'-']
    signal.throwIfAborted()
    onMessage?.('cli',[bin,...args].map(s=>/[\s"]/.test(s)?JSON.stringify(s):s).join(' '))
    let answer,diagnostic=''
    await new Promise((resolve,reject)=>{
      const child=spawn(bin,args,{cwd,env:cliEnv(bin),windowsHide:true,signal,stdio:['pipe','pipe','pipe']})
      if (!turn.sent) onMessage?.('prompt',input)
      turn.sent=true
      // One stdout chunk can contain the thread ID and subsequent tool events.
      // Finish saving the ID before dispatching any later event in that chunk.
      let events=Promise.resolve()
      async function dispatch(line){
        if(signal.aborted) return
        let event
        try { event=JSON.parse(line) } catch { return }
        if(event?.type==='thread.started' && conversation && /^[a-f0-9-]{36}$/.test(event.thread_id)){
          try { await conversation.onThread(event.thread_id) }
          catch (err) { report('thread',err); onMessage?.('error','无法保存 CLI 会话编号。') }
        }
        if(event?.type==='turn.completed') reportUsage(conversation,event.usage,event.model_context_window)
        if(event?.type==='token_count') reportUsage(conversation,event.info)
        if(event?.type==='context_compacted'||(event?.type==='item.completed'&&event.item?.type==='context_compaction')){
          conversation?.onContext?.({compacted:true})
        }
        if(event?.type==='turn.failed') diagnostic=event.error?.message
        if(event?.type==='error' && event.message) onMessage?.('system','CLI 连接出现异常，正在等待结果…')
        const item=event?.item
        if(item && !['reasoning','error'].includes(item.type)) turn.started=true
        if(event?.type==='item.completed'){
          if(item?.type==='agent_message') answer=item.text
          if(item?.type==='command_execution') onMessage?.('system','命令退出码 '+(item.exit_code??'未知'))
          if(item?.type==='command_execution'||item?.type==='mcp_tool_call'||item?.type==='image_view'){
            onMessage?.('tool-end','',item.id,stepMeta(item,true))
          }
          if(item?.type==='file_change') for(const change of item.changes??[]){
            const changeKind=String(change?.kind||'update')
            const changePath=String(change?.path||'')
            if(changePath) onMessage?.('change',changeKind+' '+changePath,item.id,{kind:'change',changeKind,path:changePath})
          }
        }
        const message=publicMessage(event)
        if(message) onMessage?.(...message,item.id,message[0]==='tool'?stepMeta(item,false):undefined)
      }
      createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
        events=events.then(()=>dispatch(line))
        events.catch(reject)
      })
      // Do not expose stderr or raw provider errors, which may contain credentials.
      let hint=''
      child.stderr.setEncoding('utf8')
      child.stderr.on('data',s=>{if(/401|unauthorized/i.test(s)) hint='登录失效，请运行 codex login。'})
      const startup=setTimeout(()=>{
        if(!turn.started){
          hint='等待首条消息超时。'
          child.kill()
        }
      },120000)
      child.once('close',()=>clearTimeout(startup))
      child.once('error',error=>{if (!signal.aborted) reject(error)})
      child.stdin.on('error',()=>{})
      child.once('close',code=>events.then(()=>{
        if(signal.aborted) return reject(signal.reason)
        if(code===0 && !diagnostic) return resolve()
        const reason=hint || (/401|unauthorized/i.test(diagnostic) ? '登录失效，请运行 codex login。'
          : /429|quota/i.test(diagnostic) ? '请检查额度或稍后重试。' : '请检查 CLI 版本、模型和网络。')
        reject(Error('Codex CLI 调用失败'+(code==null?'':'（退出码 '+code+'）')+'，'+reason))
      },reject))
      child.stdin.end(input)
    })
    const last=(await readFile(output,'utf8').catch(()=>'')) || answer
    if (!last?.trim()) throw Error('Codex CLI 未返回结果。')
    try { return JSON.parse(last) } catch { throw Error('Codex CLI 返回的报告不是有效 JSON。') }
  } finally {await rm(temp,{force:true,recursive:true})}
}
