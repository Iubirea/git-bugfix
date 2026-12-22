import {startLog,workerEnv,report} from './lib/errors.js'
import {spawn} from 'node:child_process'
import {readFile,unlink,realpath,stat} from 'node:fs/promises'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
import {resolveRepo} from './lib/git.js'
import {projectApiVersion,sessionFile,serve} from './server.js'
import {checkLogin} from './codex.js'
import {nativeCommand,serveNativeTools} from './lib/native-mcp.js'

async function session(root,start,upgrade){
  const file=sessionFile(root)
  for(let i=0;i<50;i++){
    let s
    try {s=JSON.parse(await readFile(file,'utf8'))}
    catch(e){
      if(e instanceof SyntaxError){await sleep(150);continue}
      if(e.code!=='ENOENT') throw e
      if(!start)return null
      return new Promise((resolve,reject)=>{
        const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'serve',root],{
          cwd:root,env:workerEnv(),detached:true,windowsHide:true,stdio:['ignore','ignore','ignore','ipc']
        })
        child.once('error',reject)
        child.once('exit',()=>reject(Error('工作台启动失败，请检查 Git 和目录权限。')))
        child.once('message',msg=>{
          child.disconnect()
          child.unref()
          if(msg.error?.includes('EEXIST'))resolve(session(root,start,upgrade))
          else if(msg.error)reject(Error(msg.error))
          else resolve(msg)
        })
      })
    }
    if(!/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{64}\/$/.test(s.url))throw Error('工作台会话文件无效。')
    try {
      const res=await fetch(s.url+'project',{redirect:'error',signal:AbortSignal.timeout(1500)})
      const project=res.ok && await res.json()
      if(project && project.cwd.toLowerCase()===root.toLowerCase()){
        if(!upgrade || (project.apiVersion??1)>=projectApiVersion)return s
        // The worker rejects shutdown during active tasks or writes.
        const stopped=await fetch(s.url+'shutdown',{method:'POST',redirect:'error',signal:AbortSignal.timeout(3000)})
        if(!stopped.ok)return {...s,upgradePending:true}
        await sleep(150)
        continue
      }
    } catch {}
    try {process.kill(s.pid,0)}
    catch(e){
      if(e.code==='ESRCH'){
        if(JSON.parse(await readFile(file,'utf8')).url===s.url)await unlink(file)
        continue
      }
      throw e
    }
    await sleep(200)
  }
  throw Error('已有工作台未响应，请稍后再试。')
}
function open(url){
  const [app,args]=process.platform==='win32'?['rundll32.exe',['url.dll,FileProtocolHandler',url]]:
    [process.platform==='darwin'?'open':'xdg-open',[url]]
  const child=spawn(app,args,{detached:true,stdio:'ignore',windowsHide:true})
  child.on('error',err=>{report('browser-launch',err);console.error('请手动打开上方网址。')})
  child.unref()
}
function projectApi(s){
  return async function api(action,payload){
    const opts=payload===undefined?{}:{method:'POST',body:Buffer.isBuffer(payload)?payload:JSON.stringify(payload)}
    const res=await fetch(s.url+'api/git-bugfix/'+action,{...opts,redirect:'error'})
    const result=await res.json()
    if(!res.ok||result.ok===false)throw Error(result.error||'请求失败')
    return result
  }
}

async function nativeProject(cwd){
  if(typeof cwd!=='string'||!path.isAbsolute(cwd)||/^[/\\]{2}/.test(cwd))throw Error('请选择本机 Git 项目绝对路径。')
  const repo=await resolveRepo(await realpath(cwd))
  if(!repo?.head)throw Error('请选择已有提交记录的本地 Git 项目文件夹。')
  const root=await realpath(repo.root)
  if(root.toLowerCase().split(path.sep).includes('.codex-git-bugfix'))throw Error('请使用主项目路径。')
  const s=await session(root,true,true)
  if(s.upgradePending)throw Error('请等待旧版项目任务结束后重试。')
  return s
}

async function main(){
  const [cmd='open',cwd='.',...args]=process.argv.slice(2)
  if(cmd==='mcp')return serveNativeTools(async project=>projectApi(await nativeProject(project)))
  if(cmd==='native'){
    const s=await nativeProject(cwd)
    const [action='list',json='{}']=args
    if(action==='open'||action==='url'){
      const url=s.url+'?native=1'
      console.log(url)
      if(action==='open')open(url)
      return
    }
    const input=JSON.parse(json)
    console.log(JSON.stringify(await nativeCommand(projectApi(s),action,input,process.env.CODEX_THREAD_ID)))
    return
  }
  if(cmd==='check'){checkLogin();console.log('Codex CLI 已登录');return}
  if(!['serve','open','url','close','status','state','add','import','fix','batch','continue','stop','settings','skills','model','diff','merge','integrate','apply-all','retry','wait'].includes(cmd))throw Error('未知操作')
  const repo=await resolveRepo(await realpath(cwd))
  if(!repo?.head)throw Error('请选择已有提交记录的本地 Git 项目文件夹。')
  const root=await realpath(repo.root)
  if(cmd==='serve'){
    const s=await serve(root,undefined,{
      nativeProjectUrl:async target=>(await nativeProject(target)).url+'?native=1'
    })
    if(process.send)process.send(s)
    else console.log(s.url)
    return
  }
  const needsUpdate=['retry','fix','batch','continue','apply-all','merge'].includes(cmd)
  const s=await session(root,cmd!=='close',needsUpdate||cmd==='url'||cmd==='open')
  if(needsUpdate&&s.upgradePending)throw Error('项目服务版本过旧，请等待当前任务结束后重试。')
  if(cmd==='close'){
    if(s)console.log(await (await fetch(s.url+'shutdown',{method:'POST'})).text())
    else console.log('此项目的工作台未运行。')
    return
  }
  if(cmd==='open'||cmd==='url'){
    console.log(s.url)
    if(cmd==='open')open(s.url)
    return
  }
  const api=projectApi(s)
  let data
  if(cmd==='state'||cmd==='status'||cmd==='wait'){
    const until=Date.now()+Math.min(120,Number(args[0]||20))*1000
    do {
      data=await api('state')
      if(cmd!=='wait'||(!data.state.batch.running&&!data.state.batch.activeKeys.length&&!data.state.counts.preparing&&!data.state.counts.running)||Date.now()>=until)break
      await sleep(1500)
    }while(true)
  }else if(cmd==='import'){
    const f=path.resolve(args[0])
    const info=await stat(f)
    if(info.isDirectory())data=await api('import-folder',{folderPath:f,mode:'append'})
    else {
      if(!/\.(xlsx|csv)$/i.test(f)||info.size>32*1024**2)throw Error('仅支持 32 MiB 以内的 XLSX 或 CSV，较大文件请导入文件夹。')
      data=await api('import?mode=append&name='+encodeURIComponent(path.basename(f)),await readFile(f))
    }
  }else if(cmd==='add') data=await api('import-text',{content:args.join(' '),mode:'append'})
  else if(cmd==='diff')data=await api('diff?'+new URLSearchParams({key:args[0],file:args[1]}))
  else if(cmd==='settings'){
    if(args[2]!==undefined&&!['true','false'].includes(args[2]))throw Error('自动提交请使用 true 或 false。')
    data=await api(cmd,{baseBranch:args[0],verify:args[1]===undefined?undefined:args[1]==='true',
      autoApply:args[2]===undefined?undefined:args[2]==='true'})
  }
  else if(cmd==='model'){
    const catalog=await api('models')
    if(!args.length) data={...catalog,selected:catalog.defaultModel}
    else {
      const {state}=await api('state')
      const bug=state.bugs.find(item=>item.key===args[1])
      if(!bug?.desktopThreadId)throw Error('请提供已有对话的缺陷 key。全局模型请在 Codex 中设置。')
      const codexModel=args[0]==='default'?catalog.defaultModel:args[0]
      data=await api('thread-settings',{key:bug.key,conversationId:bug.conversationId,threadId:bug.desktopThreadId,codexModel})
    }
  }
  else if(cmd==='skills'){
    const {state}=await api('state')
    if(!args.length){
      console.log(JSON.stringify({manageSkills:state.settings.manageSkills,useAllSkills:state.settings.useAllSkills,skills:state.skills.map(({name,path,source,selected})=>({name,path,source,selected}))}))
      return
    }
    if(args[0]==='off')data=await api('settings',{manageSkills:false})
    else if(args[0]==='all')data=await api('settings',{manageSkills:true,useAllSkills:true})
    else if(args[0]==='manual')data=await api('settings',{manageSkills:true,useAllSkills:false})
    else if(args[0]==='none')data=await api('settings',{manageSkills:true,useAllSkills:false,skillPaths:[]})
    else {
      if(!args.every(f=>state.skills.some(s=>s.path===f)))throw Error('技能路径无效，请先查看可用技能。')
      data=await api('settings',{skillPaths:args,useAllSkills:false})
    }
  }
  else if(cmd==='batch')data=await api(cmd,{keys:args.length?args:undefined})
  else data=await api(cmd,{key:args[0],guidance:args.slice(1).join(' ')})
  if(!data.state||cmd==='state')console.log(JSON.stringify(data))
  else {
    const {repo,settings,counts,batch,integration,merge,bugs}=data.state
    console.log(JSON.stringify({repo,settings,counts,batch,integration,merge,imported:data.counts,
      bugs:bugs.map(({key,id,title,fix})=>({key,id,title,status:fix.status,summary:fix.summary,detail:fix.detail,
        error:fix.error,verification:fix.verification,files:fix.files,commit:fix.commitSha}))}))
  }
}
if(process.argv[2]!=='close') startLog(import.meta.url)
main().catch(e=>{report('cli',e);if(process.send)process.send({error:e.message});else console.error(e.message);process.exitCode=1})
