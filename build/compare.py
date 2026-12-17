from pathlib import Path
p=Path('desktop/plugins/git-bugfix/skills/bugfix/scripts')
def read(f):return (p/f).read_text(encoding='utf8')
def put(f,v):(p/f).write_text(v,encoding='utf8')
v=read('client.js')
a=v.index("    /**\n     * Render one hunk")
b=v.index('    function createDiffView',a)
v=v[:a]+Path('build/compare.js').read_text(encoding='utf8')+v[b:]
a=v.index("        else if (comparison.kind === 'conflict')")
b=v.index("        return h('div', { className: 'bf-diff-root' },",a)
v=v[:a]+"        else content=h(Comparison,{data:comparison,key:file})\n"+v[b:]
a=v.index('.bf-diff-body {')
v=v[:a]+v[v.index('\n`',a):]
v=v.replace('const {cwd} = await res.json()', "const {cwd,layout} = await res.json()\n      preferredLayout=layout==='stack'?'stack':'side'")
put('client.js',v)
v=read('server.js')
if 'const layoutFile' not in v:
 v=v.replace('  const routes=new Map()',"""  const layoutFile=path.join(path.dirname(registry),'layout.txt')
  let layout=(await readFile(layoutFile,'utf8').catch(()=>''))==='stack'?'stack':'side'
  const routes=new Map()""").replace('JSON.stringify({cwd:root})','JSON.stringify({cwd:root,layout})')
 v=v.replace("    if(file==='shutdown'", """    if(file==='layout' && req.method==='POST'){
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
    if(file==='shutdown'""")
 put('server.js',v)

