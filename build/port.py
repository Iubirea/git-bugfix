from pathlib import Path
import shutil,json
root=Path('desktop')
p=root/'plugins/git-bugfix'
s=p/'skills/bugfix/scripts'
o=Path('original/package')
def put(f,v):
 f.parent.mkdir(parents=True,exist_ok=True)
 f.write_text(v if type(v)==str else json.dumps(v,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
meta=dict(name='git-bugfix',version='0.4.1',description='导入 Excel、CSV、附件或文字缺陷，用 Codex 在独立 Git 工作区逐条修复并审阅差异。',license='MIT')
ui=dict(displayName='Git 缺陷修复台',shortDescription=meta['description'],longDescription='打开本地工作台，管理缺陷、补充截图、批量修复并检查变更。使用本机 Codex CLI 和 Git，最终合并由你决定。',category='Developer Tools',capabilities=['Read','Write'],brandColor='#2263D5',composerIcon='./assets/icon.svg',logo='./assets/icon.svg',defaultPrompt=['打开当前项目的 Git 缺陷修复台','查看当前项目的缺陷队列和修复进度','导入缺陷表，先让我核对列表'])
ext=dict(requires_local_executor=True,interface=ui)
put(p/'plugin.json',{'$schema':'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',**meta,'extensions':{'com.openai':ext}})
put(p/'.codex-plugin/plugin.json',dict(**meta,**ext,skills='./skills/'))
put(root/'.agents/plugins/marketplace.json',dict(name='git-bugfix-local',interface=dict(displayName='本地 Git 工具'),plugins=[dict(name='git-bugfix',source=dict(source='local',path='./plugins/git-bugfix'),policy=dict(installation='AVAILABLE',authentication='ON_INSTALL'),category='Developer Tools')]))
shutil.copyfile(o/'icon.svg',p/'assets/icon.svg')
shutil.copyfile(o/'LICENSE',p/'LICENSE')
put(s/'package.json',dict(type='module',private=True,engines=dict(node='>=20')))
for mod in ['react','react-dom']:
 m=Path('build/node_modules')/mod
 shutil.copyfile(m/'umd'/f'{mod}.production.min.js',s/f'{mod}.js')
 shutil.copyfile(m/'LICENSE',s/f'{mod}.LICENSE')
for f in [o/'index.js',*(o/'lib').glob('*.js'),*(o/'test').glob('*.mjs'),o/'client.js']:
 v=f.read_text(encoding='utf8').replace('.dsh-git-bugfix','.codex-git-bugfix').replace('dsh-git-bugfix','git-bugfix').replace('DSH Git Bugfix','Git Bugfix').replace('DSH 已重启','工作台已重启')
 if f.name=='index.js':
  v=v.replace('const facts = requestFacts(params, body)','const facts = ctx.facts').replace('const facts = requestFacts(url.searchParams, null)','const facts = ctx.facts')
  v=v.replace('subagentProvider: body?.subagentProvider',"subagentProvider: 'codex'")
  v=v.replace('const fixer = new Fixer({ ctx, store })','const fixer = new Fixer({ ctx, store })\n  ctx.fixer = fixer')
  v=v[:v.index('/**\n * Extract session facts')]+v[v.index('/**\n * Host plugin entry'):]
 if f.name=='state.js':
  v=v.replace('normalizeSubagentProvider(stored?.settings?.subagentProvider)',"normalizeSubagentProvider(stored?.settings?.subagentProvider ?? 'codex')")
 if f.name=='fixer.js':
  # Never guess ownership of a Git branch by its name.
  a=v.index('    const listed = await git(',v.index('async cleanupOrphanArtifacts'))
  v=v[:a]+v[v.index('\n  }',a):]
  v=v.replace("    const keepBranches = new Set(clearAll ? [] : record.bugs.map(b => b.fix?.branch).filter(Boolean))","")
  v=v.replace('...(isSpawn && outputSchema !== undefined','...(outputSchema !== undefined').replace('read_image','view_image')
 if f.name=='client.js':
  v="(() => {\n"+v[v.index('    const h = React.createElement'):v.index('    /**\n     * Client plugin entry:')]
  v=v.replace("'/api/git-bugfix/","'api/git-bugfix/").replace("useState('replace')","useState('append')").replace("h('option', { value: 'spawn' }, t('settings.subagentProviderSpawn')),","")
  v=v.replace("disabled: busy,\n              onChange: event => update('subagentProvider'","disabled: true,\n              onChange: event => update('subagentProvider'")
  v=v.replace('选择 Codex 时将调用已安装的 @deepseek-ai/dsh-subagent-codex，权限由该插件自身的 permissionMode 控制（不继承当前对话自动审查）','使用本机 Codex CLI 登录与额度。修复时会向模型提供相关代码和缺陷内容。').replace('Uses installed @deepseek-ai/dsh-subagent-codex; permissions follow its own permissionMode instead of this chat auto-review','Uses your local Codex CLI login and quota.').replace('AI 缺陷自动修复台','Git 缺陷修复台')
  v=v.replace("h('span', { className: 'bf-title' }, t('page.title')),","h('img',{src:'icon.svg',width:32,height:32,alt:''}), h('span', { className: 'bf-title' }, t('page.title')), h('span',{className:'project',title:cwd},cwd.split(/[\\\\/]/).pop()),")
  v+=Path('build/ui.js').read_text(encoding='utf8')
 if f.name=='fixer.test.mjs': v=v.replace('read_image','view_image')
 if f.parent.name=='test': put(Path('build/test')/f.name,v.replace("'../lib/","'../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/"))
 else: put(s/f.relative_to(o),v)


