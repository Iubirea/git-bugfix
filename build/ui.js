    const t = key => zh[key] ?? en[key] ?? key
    const style = document.createElement('style')
    style.textContent = STYLE + DIFF_STYLE
    document.head.prepend(style)
    const panel = document.querySelector('dialog')
    const diff = ReactDOM.createRoot(document.querySelector('#diff'))
    const Diff = createDiffView(t)
    const sidebarRight = { openTab(kind, {params}) {
      const tab = {navigation:{params}}
      diff.render(h(Diff,{useTabInfo:()=>({tab})}))
      if (!panel.open) panel.showModal()
    }}
    panel.addEventListener('close', () => diff.render(null))
    document.querySelector('#close').onclick = () => panel.close()
    async function mount(){
      const res = await fetch('project')
      if (!res.ok) throw Error('工作台已关闭，请重新打开。')
      const {cwd} = await res.json()
      const View = createView(t,{sidebarRight})
      ReactDOM.createRoot(document.querySelector('main')).render(h(View,{
        sessionId:'desktop',useSessions:pick=>pick({byId:{desktop:{cwd}}})
      }))
    }
    mount().catch(err=>document.querySelector('main').textContent=err.message)
})()
