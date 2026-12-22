import {fileURLToPath} from 'node:url'
import {build,transform} from 'esbuild'
import obfuscator from 'javascript-obfuscator'
import {zipSync,unzipSync} from 'fflate'
import {readFileSync as read,writeFileSync as write,mkdirSync,mkdtempSync,rmSync,renameSync} from 'node:fs'
import {resolve,join,relative,sep} from 'node:path'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

process.chdir(fileURLToPath(new URL('../..',import.meta.url)))
const mode=process.argv[2]
assert(['1','2','3'].includes(mode))
const target=process.argv[3] || process.execPath
const win=read(target).subarray(0,2).toString()==='MZ'
const out=resolve(win?'dist':'dist/native-test')
mkdirSync(out,{recursive:true})
const tmp=mkdtempSync(join(out,'.release-'))
const core='desktop/plugins/git-bugfix', scripts=core+'/skills/bugfix/scripts'
const version=JSON.parse(read(core+'/.codex-plugin/plugin.json')).version
assert(/^\d+\.\d+\.\d+$/.test(version))
const text=file=>read(file,'utf8').replaceAll('\r\n','\n')
const assets={}, files={}
function asset(key,data){
  const path=join(tmp,'asset'+Object.keys(assets).length)
  write(path,data)
  assets[key]=path
}
function replace(source,from,to){
  const result=source.replace(from,to)
  assert.notEqual(result,source,'入口已变更 '+from)
  return result
}
function hide(code,target){
  return obfuscator.obfuscate(code,{target,seed:421,compact:true,stringArray:true,
    stringArrayThreshold:0.8,renameGlobals:false,sourceMap:false,ignoreImports:true}).getObfuscatedCode()
}
function adapt(file){
  let s=text(file)
  if(file==='web/server.mjs'){
    s=replace(s,/const here =[\s\S]*?const files =/, `import {resolveRepo} from '../${scripts}/lib/git.js'
import {sessionFile} from '../${scripts}/server.js'
import {readProjectsRegistry,writeProjectsRegistry} from '../${scripts}/lib/concurrency.js'
import {startLog,workerEnv,report,browserError,logName,resumeLog} from '../${scripts}/lib/errors.js'
const here='web/', scripts='ui/', core='ui/', cli='cli'
const files =`)
    s=replace(s,"new URL('assets/', core)",'core')
    s=replace(s,'await readFile(new URL(file, base))','Buffer.from(getAsset(base+file))')
  } else if(file===scripts+'/server.js'){
    s=replace(s,/await readFile\(new URL\(file==='icon.svg'.*?import.meta.url\)\)/,"Buffer.from(getAsset('ui/'+file))")
  } else if(file==='web/launch.mjs'||file===scripts+'/bugfix.mjs'){
    s=replace(s,'fileURLToPath(import.meta.url)',file.startsWith('web')?"'web'":"'cli'")
  } else if(file==='desktop/install.mjs'){
    s=replace(s,/for\(const dir of .*?\n/,'await installFiles(base)\n')
    s=replace(s,"'bugfix.mjs'","'Git-Bugfix.exe'")
    s="import {installFiles} from '../build/release/entry.mjs'\n"+s
  }
  return {contents:"import {getAsset} from 'node:sea'\n"+s,loader:'js'}
}
try {
  for(const name of ['.codex-plugin/plugin.json','plugin.json','mcp.json','assets/icon.svg','LICENSE','skills/bugfix/SKILL.md',
    ...['react.LICENSE','react-dom.LICENSE','lib/smol-toml.LICENSE'].map(x=>'skills/bugfix/scripts/'+x)]){
    const data=name.endsWith('.md')?Buffer.from(replace(text(core+'/'+name),'node "<技能目录>/scripts/bugfix.mjs"','& "<技能目录>/scripts/Git-Bugfix.exe" cli')):read(core+'/'+name)
    if(name==='mcp.json'){
      const config=JSON.parse(data)
      Object.assign(config.mcpServers['git-bugfix'],{command:'./skills/bugfix/scripts/Git-Bugfix.exe',args:['cli','mcp']})
      files[name]=Buffer.from(JSON.stringify(config))
    } else files[name]=data
    asset('plugins/git-bugfix/'+name,files[name])
  }
  asset('.agents/plugins/marketplace.json',read('desktop/.agents/plugins/marketplace.json'))
  for(const name of ['index.html','errors-client.js','client.js','react.js','react-dom.js','theme.css','icon.svg','web/index.html','web/picker.js','web/web.css']){
    const path=name.startsWith('web/')?name:name==='icon.svg'?core+'/assets/icon.svg':scripts+'/'+name
    let data=read(path)
    if(['errors-client.js','client.js','web/picker.js'].includes(name))
      data=hide((await transform(text(path),{minify:true,legalComments:'none'})).code,'browser')
    asset(name.startsWith('web/')?name:'ui/'+name,data)
  }
  const result=await build({entryPoints:['build/release/entry.mjs'],platform:'node',format:'esm',bundle:true,
    write:false,minify:true,target:'node26',legalComments:'none',
    define:{DEFAULT_MODE:JSON.stringify(['','install','web','cli'][mode]),PLUGIN_FILES:JSON.stringify(Object.keys(assets).filter(k=>k.startsWith('plugins/')||k.startsWith('.agents/')))},
    plugins:[{name:'local-entry',setup(b){
      b.onLoad({filter:/[\\/](server\.m?js|install\.mjs|launch\.mjs|bugfix\.mjs)$/},args=>adapt(relative(process.cwd(),args.path).split(sep).join('/')))
    }}]})
  const main=join(tmp,'app.mjs'), config=join(tmp,'config.json'), binary=join(tmp,'Git-Bugfix.exe')
  write(main,hide(result.outputFiles[0].text,'node'))
  execFileSync(process.execPath,['--check',main])
  write(config,JSON.stringify({main,mainFormat:'module',executable:target,output:binary,assets,disableExperimentalSEAWarning:true,useSnapshot:false,useCodeCache:false}))
  execFileSync(process.execPath,['--build-sea',config],{stdio:'inherit'})
  const bytes=read(binary)
  for(const marker of ['async function session(root,start,upgrade)','class FixerError extends','function resolvePluginPath(','/** Locale namespace for this plugin','function desktopCli(bin)','sourcesContent":["import {spawn']){
    assert(!bytes.includes(marker),marker)
  }
  const name='Git-Bugfix-'+version+'-'+['','Setup.exe','Portable.exe','Plugin.zip'][mode]
  const dest=join(out,name)
  if(mode==='3'){
    const key='skills/bugfix/scripts/Git-Bugfix.exe'
    files[key]=[bytes,{attrs:0o100755*65536,os:3}]
    const data=zipSync(files,{level:5})
    const unpacked=unzipSync(data)
    assert.deepEqual(Buffer.from(unpacked[key]),bytes)
    assert(!Object.keys(unpacked).some(x=>/\.(m?js|cjs|map)$/i.test(x)))
    write(join(tmp,name),data)
    renameSync(join(tmp,name),dest)
  }else renameSync(binary,dest)
  console.log(dest,createHash('sha256').update(read(dest)).digest('hex'))
} finally {rmSync(tmp,{force:true,recursive:true})}
