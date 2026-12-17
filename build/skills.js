// Direct bundles, flat Markdown and the standard Codex .system bundles.
function roots(repo){
  const home=homedir()
  const dirs=[
    ['project-agents',path.join(repo,'.agents','skills')],
    ['project-codex',path.join(repo,'.codex','skills')],
    ['global-agents',path.join(home,'.agents','skills')],
    ['global-codex',path.join(home,'.codex','skills')],
  ]
  if(process.env.CODEX_HOME && path.isAbsolute(process.env.CODEX_HOME)){
    dirs.push(['global-custom',path.join(process.env.CODEX_HOME,'skills')])
  }
  return dirs
}

function inside(root,file){
  const rel=path.relative(root,file)
  return rel!=='' && !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep)
}

async function allowed(repo,base,file,source) {
  if(!inside(base,file))return false
  const parts=path.relative(base,file).split(path.sep)
  if(parts[0]==='.system' && source.startsWith('global-'))parts.shift()
  if(!((parts.length===1 && /\.md$/i.test(parts[0])) ||
       (parts.length===2 && parts[1]==='SKILL.md')))return false
  // Only user-managed global roots may contain linked bundles outside the repo.
  if(source.startsWith('project-')){
    const realBase=await realpath(base)
    if(!inside(await realpath(repo),realBase)||!inside(realBase,await realpath(file)))return false
  }
  const info=await stat(file)
  return info.isFile() && info.size<=512*1024
}

export async function scanRepoSkills(repo){
  const skills=[]
  const seen=new Set()
  for(const [source,base] of roots(repo)){
    const folders=[base]
    if(source.startsWith('global-'))folders.push(path.join(base,'.system'))
    for(const folder of folders){
      let entries
      try { entries=await readdir(folder,{withFileTypes:true}) }catch{continue}
      for(const entry of entries){
        if(entry.name.startsWith('.'))continue
        const dir=path.join(folder,entry.name)
        try {
          const bundle=entry.isDirectory()||entry.isSymbolicLink()&&(await stat(dir)).isDirectory()
          const file=bundle?path.join(dir,'SKILL.md'):dir
          if(seen.has(file)||!await allowed(repo,base,file,source))continue
          const parsed=parseSkillDocument(await readFile(file,'utf8'))
          const item={name:parsed.name||(bundle?entry.name:path.basename(file,path.extname(file))),
            description:parsed.description.slice(0,1600),whenToUse:parsed.whenToUse,path:file,source}
          item.score=bugfixScore(item)
          skills.push(item)
          seen.add(file)
        }catch{/* Skip removed or inaccessible skills. */}
      }
    }
  }
  return skills.sort((a,b)=>Number(a.source.startsWith('global'))-Number(b.source.startsWith('global')) ||
    b.score-a.score || a.name.localeCompare(b.name,'zh-CN'))
}

export async function readSkillBody(repo,file,maxBytes=48*1024){
  if(!file||!path.isAbsolute(file))return null
  for(const [source,base] of roots(repo)){
    try{
      if(!await allowed(repo,base,file,source))continue
      const doc=parseSkillDocument(await readFile(file,'utf8'))
      const bytes=Buffer.from(doc.body)
      const truncated=bytes.length>maxBytes
      const body=truncated?new TextDecoder().decode(bytes.subarray(0,maxBytes),{stream:true})+'\n（skill 内容过长，已截断）':doc.body
      return {name:doc.name||path.basename(path.dirname(file)),description:doc.description,path:file,body,truncated}
    }catch{continue}
  }
  return null
}
