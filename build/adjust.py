from pathlib import Path
s=Path("desktop/plugins/git-bugfix/skills/bugfix/scripts")
p=s/'client.js'
v=p.read_text(encoding='utf8')
a=v.index("          h('label', { className: 'bf-field bf-field--wide' },",v.index("t('settings.baseBranch')"))
b=v.index("          h('div', { className: 'bf-field' },",a)
c=v.index("          h('label', { className: 'bf-field' },",b)
d=v.index("        ),\n        localError",c)
v=v[:a]+v[b:c]+"""        ),
        h('details', {className:'advanced'},
          h('summary',null,'高级设置 · 提交注释、排查策略、并行数和项目上下文'),
          h('div',{className:'bf-settings-grid'},
"""+v[a:b]+v[c:d]+"          ),\n"+v[d:]
v=v.replace("const response = await call(API.integrate, {})","if (!window.confirm('将本轮修复合并到本地分支 '+settings.baseBranch+'？请先检查文件差异和验证结果。')) return\n          const response = await call(API.integrate, {})").replace("}, [call, setNotice, t])\n\n        const onResetIntegration","}, [call, setNotice, t, settings.baseBranch])\n\n        const onResetIntegration")
v=v.replace('右侧栏','差异窗口').replace('在右侧','在弹窗中').replace("t('settings.required'))","t('settings.required')),\n          h('span',{className:'bf-muted'},'修复使用本机 Codex 登录和额度。请仅在可信项目中运行，相关代码和缺陷内容会提供给模型。')")
p.write_text(v,encoding='utf8')

v=v.replace('data.batch?.running === true\n        ||','data.batch?.running === true\n        || data.batch?.activeKeys?.length > 0\n        ||')
v=v.replace('&& merge === null && batch.running !== true','&& merge === null && batch.running !== true && !batch.activeKeys?.length')
v=v.replace('const applyableCount = bugs.filter','const applyableCount = batch.activeKeys?.length ? 0 : bugs.filter')
v=v.replace("t('settings.required')),\n          h('span',{className:'bf-muted'},'修复使用本机","t('settings.required')),\n          ready && h('span',{className:'bf-muted'},'修复使用本机")
v=v.replace("incomplete && h('span', { className: 'bf-settings-required' }, t('settings.required')),\n          ready &&", "incomplete && h('span', { className: 'bf-settings-required' }, t('settings.required')),\n          incomplete &&")
p.write_text(v,encoding='utf8')
v=v.replace("bf-bug-actions', onClick: event => event.stopPropagation() },\n            files.length","bf-bug-actions' },\n            files.length")
p.write_text(v,encoding='utf8')
