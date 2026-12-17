    // Both panes consume the same row array. A missing peer leaves a striped gap.
    function alignedRows(data) {
      const rows = []
      const pair = (a,b) => {
        for(let i=0;i<Math.max(a.length,b.length);i++) rows.push([a[i],b[i]])
      }
      const caption = (left,right=left) => rows.push([{label:left},{label:right}])
      if(data.kind==='conflict') {
        let section='common', a=[], b=[], block=0
        for(const [i,line] of data.lines.entries()){
          if(/^<{7,}\s/.test(line) && section==='common'){
            section='ours'
            caption('冲突 '+(++block))
          }else if(/^\|{7,}\s/.test(line) && section==='ours') section='ancestor'
          else if(/^={7,}\s*$/.test(line) && ['ours','ancestor'].includes(section))section='theirs'
          else if(/^>{7,}(?:\s|$)/.test(line)&&section==='theirs'){
            pair(a,b)
            a=[];b=[];section='common'
          }else if(section==='ours')a.push({no:i+1,value:line,change:true})
          else if(section==='theirs')b.push({no:i+1,value:line,change:true})
          else if(section==='common'){
            const cell={no:i+1,value:line}
            rows.push([cell,cell])
          }
        }
        if(section!=='common'){pair(a,b);caption('冲突片段不完整')}
      }else{
        for(const [index,hunk] of data.hunks.entries()){
          let left=hunk.oldStart,right=hunk.newStart,removed=[],added=[],last=[]
          const flush=()=>{pair(removed,added);removed=[];added=[]}
          const label=(start,len)=>'差异 '+(index+1)+'  ·  '+(len?'第 '+start+' 行起':'此侧无对应行')
          caption(label(left,hunk.oldLines),label(right,hunk.newLines))
          for(const line of hunk.lines){
            const value=line.slice(1)
            if(line[0]==='-'){
              const cell={no:left++,change:true,value}
              removed.push(cell);last=[cell]
            }else if(line[0]==='+'){
              const cell={no:right++,change:true,value}
              added.push(cell);last=[cell]
            }else if(line[0]==='\\'){
              for(const cell of last)cell.noNewline=true
            }else{
              flush()
              last=[{no:left++,value},{no:right++,value}]
              rows.push(last)
            }
          }
          flush()
        }
      }
      return rows
    }

    let preferredLayout='side'
    function Comparison({data}){
      const rows=useMemo(()=>alignedRows(data),[data])
      const [layout,setLayout]=useState(preferredLayout)
      const [sync,setSync]=useState(true)
      const panes=useRef([])
      const anchor=useRef(null)
      const conflict=data.kind==='conflict'
      const labels=conflict?['当前分支','合入分支']:['修改前','修改后']
      const follow=(i)=>{
        const a=panes.current[i], b=panes.current[1-i]
        if(sync&&a&&b&&a.scrollTop!==b.scrollTop)b.scrollTop=a.scrollTop
      }
      React.useLayoutEffect(()=>{
        if(anchor.current){
          panes.current.forEach((pane,i)=>{
            pane.scrollTop=anchor.current[i].y
            pane.scrollLeft=anchor.current[i].x
          })
          anchor.current=null
        }
      },[layout])
      const choose=value=>{
        if(value===layout)return
        anchor.current=panes.current.map(el=>({y:el.scrollTop,x:el.scrollLeft}))
        preferredLayout=value
        setLayout(value)
        fetch('layout',{method:'POST',body:value}).catch(()=>{})
      }
      if(!rows.length)return h('div',{className:'bf-diff-status'},'没有可显示的文本差异')
      return h(React.Fragment,null,
        h('div',{className:'compare-tools'},
          h('div',{role:'group','aria-label':'比对方式',className:'switcher'},
            [['stack','上下比对'],['side','左右比对']].map(([key,label])=>h('button',{
              key,type:'button','aria-pressed':layout===key,onClick:()=>choose(key)
            },h('i',{className:key,'aria-hidden':true}),label))),
          h('label',null,h('input',{type:'checkbox',checked:sync,onChange:e=>{
            setSync(e.target.checked)
            if(e.target.checked)panes.current[1].scrollTop=panes.current[0].scrollTop
          }}),'同步滚动'),
          h('span',{className:'bf-muted'},conflict?'行号对应冲突文件':'仅显示差异及相邻代码')),
        h('div',{className:'compare '+layout},labels.map((label,i)=>
          h('section',{key:i,className:'pane pane-'+i},
            h('div',{className:'pane-name'},h('strong',null,label),
              !conflict&&h('span',null,i?'新增 '+data.added+' 行':'删除 '+data.deleted+' 行')),
            h('div',{className:'code-scroll',tabIndex:0,'aria-label':label,role:'region',
              ref:el=>{panes.current[i]=el},onScroll:()=>follow(i)},
              h('div',{className:'source'},rows.map((row,k)=>{
                const cell=row[i]
                if(!cell)return h('div',{key:k,className:'cr gap','aria-hidden':true})
                if(cell.label)return h('div',{key:k,className:'cr cap'},cell.label)
                return h('div',{key:k,className:'cr'+(cell.change?' changed':'')},
                  h('span',{className:'gutter'},cell.no),
                  h('span',{className:'sign'},cell.change?(conflict?'●':i?'+':'−'):''),
                  h('span',null,cell.value),
                  cell.noNewline&&h('small',null,'行末无换行'))
              })))))))
    }

