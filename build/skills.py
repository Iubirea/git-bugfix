from pathlib import Path
s=Path('desktop/plugins/git-bugfix/skills/bugfix/scripts')
def read(f):return (s/f).read_text(encoding='utf8')
def put(f,v):(s/f).write_text(v,encoding='utf8')
v=read('lib/skills.js')
v="""import {readdir,readFile,stat,realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import path from 'node:path'

"""+v[v.index('/** Words'):v.index('/**\n * Read one skill candidate')]+Path('build/skills.js').read_text(encoding='utf8')
put('lib/skills.js',v)
v=read('lib/state.js').replace("skills.find(skill => skill.score > 0) ?? skills[0]","skills.find(skill => skill.source.startsWith('project-') && skill.score > 1)").replace("if (!skillExists) {","if (!skillExists && stored?.settings?.skillPath !== '') {")
v=v.replace("if (!record.skills.some(skill => skill.path === record.settings.skillPath)) {","if (record.settings.skillPath && !record.skills.some(skill => skill.path === record.settings.skillPath)) {").replace("const preferred = record.skills.find(skill => skill.score > 0) ?? record.skills[0]\n      record.settings.skillPath = preferred?.path ?? ''","record.settings.skillPath = ''")
put('lib/state.js',v)
v=read('lib/fixer.js').replace('.dsh/skills','.codex/skills')
v=v.replace('    const repoBrief = await this.ensureRepoBrief(record, {',"""    if (record.settings.skillPath && !skill) throw new FixerError('missing-skill','所选技能不可用，请刷新后重新选择并保存设置。')
    const repoBrief = await this.ensureRepoBrief(record, {""")
put('lib/fixer.js',v)
v=read('client.js').replace('自动从当前仓库的 .agents/skills、.dsh/skills 中读取','读取项目和当前用户全局的 .agents/skills、.codex/skills。新增后请点右上角“刷新”。').replace('.dsh/skills','.codex/skills')
a=v.index("          h('label', { className: 'bf-field' },\n            h('span', { className: 'bf-field-label' }, t('settings.skill'))")
b=v.index("          h('div', { className: 'bf-field bf-field--wide' },",a)
skill=v[a:b].replace("(state.skills ?? []).map(skill => h('option', { key: skill.path, value: skill.path }, skill.name)),","""Object.entries({'project-agents':'项目 · .agents/skills','project-codex':'项目 · .codex/skills','global-agents':'全局 · .agents/skills','global-codex':'全局 · .codex/skills','global-custom':'全局 · CODEX_HOME/skills'}).map(([source,label])=>{
              const items=(state.skills??[]).filter(s=>s.source===source)
              return items.length?h('optgroup',{key:source,label},items.map(s=>h('option',{key:s.path,value:s.path,title:s.path},s.name+'  ·  '+label))):null
            }),""")
v=v[:a]+v[b:]
a=v.index("        ),\n        h('details', {className:'advanced'}")
v=v[:a]+skill+v[a:]
put('client.js',v)

