    function SkillPicker({draft,skills,update,busy,t}){
      const [open,setOpen]=useState(false)
      const [query,setQuery]=useState('')
      const ref=useRef()
      const toggle=useRef()
      const all=draft.useAllSkills
      const selected=new Set(draft.skillPaths)
      const labels={'project-agents':'项目 · .agents/skills','project-codex':'项目 · .codex/skills','global-agents':'全局 · .agents/skills','global-codex':'全局 · .codex/skills','global-custom':'全局 · CODEX_HOME/skills'}
      const chosen=skills.filter(s=>selected.has(s.path))
      const caption=all?'全部可用（'+skills.length+'）':chosen.length?'已选 '+chosen.length+' 项 · '+chosen.map(s=>s.name).join('、'):'不使用 skill'
      const visible=skills.filter(s=>[s.name,s.description,labels[s.source]].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
      useEffect(()=>{
        if(!open)return
        const outside=e=>{if(!ref.current?.contains(e.target))setOpen(false)}
        document.addEventListener('pointerdown',outside)
        return ()=>document.removeEventListener('pointerdown',outside)
      },[open])
      return h('div',{ref,className:'bf-field skills-picker',onKeyDown:e=>{
        if(e.key==='Escape'){setOpen(false);toggle.current.focus()}
      }},
        h('div',{className:'skill-heading'},
          h('strong',null,t('settings.skill')),
          h('label',null,h('input',{type:'checkbox',checked:all,disabled:busy,onChange:e=>update('useAllSkills',e.target.checked)}),'使用全部skill')),
        h('button',{type:'button',ref:toggle,className:'bf-select skill-toggle','aria-label':'选择缺陷修复技能','aria-expanded':open,disabled:busy,
          title:caption,onClick:()=>{setOpen(!open);setQuery('')}},
          h('span',null,caption),open?'▴':'▾'),
        open&&h('div',{className:'skill-box'},
          h('div',{className:'skill-tools'},h('input',{type:'search',placeholder:'搜索名称、目录或说明',value:query,onChange:e=>setQuery(e.target.value),autoFocus:true}),
            !all&&h('button',{type:'button',disabled:busy||!chosen.length,onClick:()=>update('skillPaths',[])},'清空')),
          h('div',{className:'skill-options'},
            !visible.length&&h('div',{className:'bf-muted'},'没有匹配的技能'),
            Object.entries(labels).map(([source,label])=>{
              const items=visible.filter(s=>s.source===source)
              if(!items.length)return null
              return h('div',{key:source},h('div',{className:'skill-source'},label),
                items.map(s=>h('label',{key:s.path,title:s.path+'\n'+s.description},
                  h('input',{type:'checkbox',disabled:busy||all,checked:all||selected.has(s.path),
                    onChange:e=>update('skillPaths',e.target.checked?[...selected,s.path]:[...selected].filter(p=>p!==s.path))}),s.name)))
            })),
          h('button',{className:'bf-btn',type:'button',onClick:()=>{setOpen(false);toggle.current.focus()}},'完成选择')),
        h('span',{className:'bf-field-hint'},all?'允许按需读取项目和全局的所有技能。取消勾选可恢复手选列表。':t('settings.skillHint')))
    }

