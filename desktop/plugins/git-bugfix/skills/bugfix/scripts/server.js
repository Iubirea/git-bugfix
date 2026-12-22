import {report,browserError} from './lib/errors.js'
import {createServer} from 'node:http'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {readFile,writeFile,mkdir,unlink,realpath,stat} from 'node:fs/promises'
import {createHash,randomBytes} from 'node:crypto'
import {homedir} from 'node:os'
import path from 'node:path'
import {apply} from './index.js'
import {startActivation,createSessionClient} from './codex.js'
import {resolvePluginPath} from './lib/paths.js'
import {git,resolveRepo} from './lib/git.js'
import {FixerError} from './lib/fixer.js'
import {readProjectsRegistry,writeProjectsRegistry} from './lib/concurrency.js'

const exec=promisify(execFile)
const base='/api/git-bugfix/'
export const projectApiVersion=18
const limit=32*1024*1024
const types={'errors-client.js':'text/javascript','react.js':'text/javascript','react-dom.js':'text/javascript','client.js':'text/javascript','index.html':'text/html','theme.css':'text/css','icon.svg':'image/svg+xml'}

export function sessionFile(root) {
  const hash=createHash('sha256').update(process.platform==='win32'?root.toLowerCase():root).digest('hex')
  return path.join(homedir(),'.git-bugfix-desktop','sessions',hash+'.json')
}

export function projectIdOf(root) {
  return createHash('sha256').update(process.platform==='win32'?root.toLowerCase():root).digest('hex').slice(0,16)
}

export async function chooseFolder(description = '选择本地 Git 项目文件夹') {
  if (process.platform !== 'win32') throw Error('当前系统暂不支持弹窗选择文件夹，请填写本地完整路径。')
  const safeDescription = String(description).replace(/'/g, "''")
  const script = [
    "$ErrorActionPreference='Stop'",
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
    'Add-Type -AssemblyName System.Windows.Forms',
    '[System.Windows.Forms.Application]::EnableVisualStyles()',
    '$dialog=New-Object System.Windows.Forms.FolderBrowserDialog',
    `$dialog.Description='${safeDescription}'`,
    '$dialog.ShowNewFolderButton=$false',
    'if($dialog.ShowDialog() -eq "OK"){[Console]::Write($dialog.SelectedPath)}',
    '$dialog.Dispose()',
  ].join('\n')
  const result = await exec('powershell.exe', ['-NoProfile', '-STA', '-Command', script],
    { windowsHide: true, encoding: 'utf8', timeout: 300000 })
  return result.stdout.trim()
}

async function validateProjectRoot(value) {
  const folder = String(value ?? '').trim().replace(/^"(.*)"$/, '$1')
  const local = name => process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(name) : path.isAbsolute(name)
  if (!local(folder) || /[\0\r\n]/.test(folder)) throw Error('请填写本机文件夹的完整路径。')
  const dir = await realpath(folder).catch(() => null)
  if (!dir || !local(dir) || !(await stat(dir).catch(() => null))?.isDirectory()) throw Error('文件夹不存在或无法访问，请检查路径。')
  const repo = await resolveRepo(dir)
  if (!repo) throw Error('所选文件夹不在 Git 仓库中，请选择项目目录或其子文件夹。')
  if (!repo.head) throw Error('这个 Git 仓库尚无提交，请先完成首次提交。')
  const canonical = await realpath(repo.root)
  await resolvePluginPath(canonical, '.codex-git-bugfix/state.json')
  const tracked = await git({ cwd: canonical, args: ['ls-files', '--', '.codex-git-bugfix'] })
  if (tracked.code !== 0 || tracked.stdout) throw Error('仓库内含受版本控制的工作台数据，请先检查 .codex-git-bugfix。')
  return canonical
}

export async function serve(root,activate=startActivation,options={}){
  await resolvePluginPath(root,'.codex-git-bugfix/state.json')
  const tracked=await git({cwd:root,args:['ls-files','--','.codex-git-bugfix']})
  if(tracked.code!==0||tracked.stdout) throw Error('仓库内含受版本控制的工作台数据，请先检查 .codex-git-bugfix。')
  const registry=sessionFile(root)
  await mkdir(path.dirname(registry),{recursive:true,mode:0o700})
  const globalConfigDir=options.globalConfigDir!==undefined?options.globalConfigDir:(process.env.GIT_BUGFIX_GLOBAL_DIR||path.join(homedir(),'.git-bugfix-desktop'))
  const pick=options.pick??chooseFolder
  const pickSkill=options.pickSkill??(() => chooseFolder('选择要导入的技能文件夹'))
  const layoutFile=path.join(path.dirname(registry),'layout.txt')
  let layout=(await readFile(layoutFile,'utf8').catch(()=>''))==='stack'?'stack':'side'
  const projects=new Map()
  const defaultId=projectIdOf(root)
  projects.set(defaultId,root)
  for (const saved of await readProjectsRegistry(globalConfigDir)) {
    const id=projectIdOf(saved)
    if(!projects.has(id)) projects.set(id,saved)
  }
  const routes=new Map()
  const facts={sessionId:'desktop',cwd:root}
  let codex=options.codexClient
  const ctx={
    codexClient:codex || activate===startActivation ? () => codex ??= createSessionClient(root) : undefined,
    facts,
    globalConfigDir,
    factsFor(request){
      const id=new URL(request.url).searchParams.get('project')
      if(!id) return facts
      const target=projects.get(id)
      if(!target) throw new FixerError('unknown-project','该项目不存在或已被移除，请重新选择项目。')
      return {sessionId:'desktop',cwd:target}
    },
    logger:console,
    effect:fn=>fn(),
    connection:{fetch:{register:r=>routes.set(r.path,r)}},
    get(name){return name==='agents'?{get:()=>({})}:name==='subagents'?{startActivation:activate}:undefined},
  }
  apply(ctx)
  const prefix='/'+randomBytes(32).toString('hex')+'/'
  let last=Date.now(),requests=0,picking=false,record,origin
  const writing=new Set()
  const isRecordBusy=r=>Boolean(r?.batch?.running||r?.runtime?.active?.size||r?.runtime?.waiters?.size||r?.runtime?.briefPromise||r?.merge?.aiResolving)
  const busy=()=>{
    if(writing.size>0) return true
    if(ctx.fixer?.store?.records){
      for(const r of ctx.fixer.store.records.values()){
        if(isRecordBusy(r)) return true
      }
    }
    return isRecordBusy(record)
  }
  const listProjects=async()=>Promise.all([...projects.entries()].map(async([id,cwd])=>{
    const rec=ctx.fixer?.store?.records?.get(cwd)
    const activeCount=(rec?.runtime?.active?.size??0)+(rec?.runtime?.waiters?.size??0)
    const exists=Boolean((await stat(cwd).catch(()=>null))?.isDirectory())
    return {id,cwd,name:path.basename(cwd)||cwd,exists,activeCount,bugCount:rec?.bugs?.length}
  }))
  async function addProject(folder){
    const canonical=await validateProjectRoot(folder)
    const id=projectIdOf(canonical)
    if(!projects.has(id)) projects.set(id,canonical)
    await writeProjectsRegistry(globalConfigDir,[...projects.values()])
    await ctx.fixer.recordFor({sessionId:'desktop',cwd:canonical})
    return {id,cwd:canonical,name:path.basename(canonical)||canonical}
  }
  async function removeProject(id){
    if(projects.size<=1) throw Error('至少需要保留一个项目。')
    const target=projects.get(id)
    if(!target) throw Error('未找到该项目。')
    const rec=ctx.fixer?.store?.records?.get(target)
    if(isRecordBusy(rec)) throw Error('该项目仍有任务在运行，请先停止或等待完成。')
    projects.delete(id)
    await writeProjectsRegistry(globalConfigDir,[...projects.values()])
  }
  const close=()=>{
    server.close()
    server.closeIdleConnections()
    // A long poll can still hold a keep-alive socket during a worker upgrade.
    const drain=setTimeout(()=>server.closeAllConnections(),3000).unref()
    server.once('close',()=>clearTimeout(drain))
  }
  async function readJsonBody(req){
    const parts=[]
    let size=0
    for await(const chunk of req){
      if((size+=chunk.length)>65536) throw Error('请求内容过大。')
      parts.push(chunk)
    }
    const text=Buffer.concat(parts).toString('utf8').trim()
    return text?JSON.parse(text):{}
  }
  async function handle(req,res){
    const send=(status,body='',type='text/plain; charset=utf-8')=>{
      res.writeHead(status,{'content-type':type,'cache-control':'no-store','referrer-policy':'no-referrer',
        'x-content-type-options':'nosniff','cross-origin-resource-policy':'same-origin',
        'content-security-policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"})
      res.end(body)
    }
    const sendJson=(status,data)=>send(status,JSON.stringify(data),'application/json; charset=utf-8')
    if ('http://'+req.headers.host!==origin || !req.url.startsWith(prefix) ||
        (req.headers.origin && req.headers.origin!==origin)) return send(403)
    last=Date.now()
    const url=new URL(req.url,origin)
    if(!url.pathname.startsWith(prefix)) return send(403)
    const file=url.pathname.slice(prefix.length)||'index.html'
    if(file==='client-error' && req.method==='POST' && req.headers.origin===origin){
      try { browserError(JSON.stringify(await readJsonBody(req))); return send(204) }
      catch { return send(400) }
    }
    if(req.method==='GET'){
      if(file==='project') return sendJson(200,{cwd:root,id:defaultId,layout,apiVersion:projectApiVersion,projects:await listProjects()})
      if(file==='projects') return sendJson(200,{ok:true,projects:await listProjects()})
      if(Object.hasOwn(types,file)) return send(200,await readFile(new URL(file==='icon.svg'?'../../../assets/icon.svg':file,import.meta.url)),types[file]+'; charset=utf-8')
    }
    if(file==='skills/browse' && req.method==='POST'){
      if(picking) return sendJson(409,{ok:false,error:'请先完成已打开的文件夹选择。'})
      picking=true
      try {
        const folder=await pickSkill()
        return sendJson(200,{ok:true,cancelled:!folder,folder:folder||''})
      } catch(err) {
        report('project',err)
        return sendJson(400,{ok:false,error:err?.message||'无法打开文件夹选择框。'})
      } finally { picking=false }
    }
    if(file==='projects/browse' && req.method==='POST'){
      if(picking) return sendJson(409,{ok:false,error:'请先完成已打开的文件夹选择。'})
      picking=true
      try {
        const folder=await pick()
        if(!folder) return sendJson(200,{ok:true,cancelled:true,projects:await listProjects()})
        const project=await addProject(folder)
        return sendJson(200,{ok:true,cancelled:false,project,projects:await listProjects()})
      } catch(err) {
        report('project',err)
        return sendJson(400,{ok:false,error:err?.message||'无法打开文件夹。'})
      } finally { picking=false }
    }
    // Native tools locate the worker by repository root. Switching projects
    // must reach that same worker instead of loading a second copy of its state.
    if(file==='projects/native-open' && req.method==='POST' && options.nativeProjectUrl){
      try {
        const {id}=await readJsonBody(req)
        const target=projects.get(id)
        if(!target || projectIdOf(await validateProjectRoot(target))!==id)throw Error('项目路径已变化，请重新选择。')
        return sendJson(200,{href:await options.nativeProjectUrl(target)})
      } catch(err) {
        return sendJson(400,{error:err.message})
      }
    }
    if(file==='projects/add' && req.method==='POST'){
      try {
        const body=await readJsonBody(req)
        const project=await addProject(body?.folderPath)
        return sendJson(200,{ok:true,project,projects:await listProjects()})
      } catch(err) {
        report('project',err)
        return sendJson(400,{ok:false,error:err?.message||'无法添加项目。'})
      }
    }
    if(file==='projects/remove' && req.method==='POST'){
      try {
        const body=await readJsonBody(req)
        await removeProject(String(body?.id??''))
        return sendJson(200,{ok:true,projects:await listProjects()})
      } catch(err) {
        report('project',err)
        return sendJson(400,{ok:false,error:err?.message||'无法移除项目。'})
      }
    }
    if(file==='layout' && req.method==='POST'){
      let mode=''
      for await (const chunk of req) {
        mode+=chunk
        if(mode.length>5)return send(400)
      }
      if(!['stack','side'].includes(mode))return send(400)
      layout=mode
      await writeFile(layoutFile,mode,{mode:0o600})
      return send(200)
    }
    if(file==='shutdown' && req.method==='POST'){
      if(busy()) return send(409,'仍有任务在运行，请先停止或等待完成。')
      res.setHeader('Connection','close')
      send(200,'工作台已关闭')
      return close()
    }
    const route=routes.get('/'+file)
    if(!record||!file.startsWith(base.slice(1))||!route?.methods.includes(req.method))return send(404)
    const post=req.method==='POST'
    const lockKey=url.searchParams.get('project')||defaultId
    if(post && writing.has(lockKey)) return sendJson(409,{ok:false,error:'上一操作尚未完成，请稍后再试。'})
    if(post) writing.add(lockKey)
    try {
      let body
      if(post) {
        const parts=[]
        let size=0
        for await(const chunk of req){
          if((size+=chunk.length)>limit)return sendJson(413,{ok:false,error:'单次上传超过 32 MiB，请改用文件夹导入。'})
          parts.push(chunk)
        }
        body=Buffer.concat(parts)
      }
      const reply=await route.fetch(new Request(url,{method:req.method,body}))
      const type=reply.headers.get('content-type')||'application/octet-stream'
      if(file.endsWith('/attachment') && !/^image\/(png|jpeg|webp|gif)$/i.test(type))res.setHeader('Content-Disposition','attachment')
      send(reply.status,Buffer.from(await reply.arrayBuffer()),type)
    } finally {if(post)writing.delete(lockKey)}
  }
  const server=createServer((req,res)=>{
    if(!server.listening){res.writeHead(503,{Connection:'close'});res.end();return}
    requests++
    handle(req,res).catch(err=>{report('worker',err);if(!res.headersSent)res.writeHead(500);res.end()}).finally(()=>requests--)
  })
  server.requestTimeout=60000
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  origin='http://127.0.0.1:'+server.address().port
  const session={pid:process.pid,url:origin+prefix}
  try {await writeFile(registry,JSON.stringify(session),{flag:'wx',mode:0o600})}
  catch(err){close();throw err}
  const timer=setInterval(()=>{if(!busy()&&!requests&&Date.now()-last>30*60*1000)close()},30000)
  server.on('close',()=>{
    clearInterval(timer)
    if(codex?.dispose)codex.dispose()
    else codex?.close()
    unlink(registry).catch(()=>{})
  })
  try {record=await ctx.fixer.recordFor(facts)}
  catch(err){close();throw err}
  return session
}
