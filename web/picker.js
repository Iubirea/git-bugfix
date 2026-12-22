(() => {
  const h = React.createElement
  const { useState, useRef, useEffect } = React
  const key = 'git-bugfix:recent:v1'
  const nameOf = cwd => cwd.split(/[\\/]/).pop() || cwd
  function recent() {
    try {
      return JSON.parse(localStorage.getItem(key) || '[]').filter(item => typeof item === 'string').slice(0, 12)
    } catch { return [] }
  }
  function save(paths) {
    try { localStorage.setItem(key, JSON.stringify(paths.slice(0, 12))) } catch {}
  }
  function icon(name) {
    const paths = {
      folder: 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 3h18',
      computer: 'M4 16V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v11M4 16h16l2 3H2l2-3Z',
      down: 'm6 9 6 6 6-6',
      close: 'M6 6l12 12M6 18 18 6',
      check: 'm5 12 4 4L19 6',
    }
    return h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, 'aria-hidden': true, fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
    h('path', { d: paths[name] }))
  }
  async function post(endpoint, body = '') {
    const res = await fetch('/' + endpoint, { method: 'POST', body })
    const data = await res.json()
    if (!res.ok) throw Error(data.error || '无法打开项目。')
    return data
  }

  function ProjectForm({ cwd, input, onClose }) {
    const [paths, setPaths] = useState(recent)
    const [running, setRunning] = useState([])
    const projects = [...new Set([...paths, ...running])]
    const [folder, setFolder] = useState('')
    const [message, setMessage] = useState('')
    const [error, setError] = useState('')
    const busy = !!message
    const active = useRef(true)
    useEffect(() => {
      active.current = true
      const controller = new AbortController()
      fetch('/projects', { signal: controller.signal })
        .then(res => res.json())
        .then(data => { if (Array.isArray(data.roots)) setRunning(data.roots) })
        .catch(() => {})
      const sync = () => setPaths(recent())
      window.addEventListener('storage', sync)
      return () => {
        active.current = false
        controller.abort()
        window.removeEventListener('storage', sync)
      }
    }, [])
    async function open(target) {
      if (busy) return
      setError('')
      try {
        if (target === undefined) {
          setMessage('请在系统窗口中选择文件夹…')
          target = (await post('browse')).folder
          if (!target || !active.current) return
          setFolder(target)
        }
        setMessage('正在打开项目…')
        const project = await post('open', target)
        if (!active.current) return
        save([project.cwd, ...recent().filter(item => item !== project.cwd)])
        location.assign(project.href)
      } catch (err) {
        setError(err instanceof TypeError ? '无法连接工作台，请重新启动网页版。' : err.message)
      } finally { setMessage('') }
    }
    return h('section', { className: 'project-form' },
      h('div', { className: 'project-heading' },
        h('h2', null, cwd ? '切换项目' : '打开本地项目'),
        onClose && h('button', { className: 'project-close', onClick: onClose, 'aria-label': '关闭项目选择' }, icon('close'))),
      cwd && h('div', { className: 'current-path' }, '当前项目　', h('span', null, cwd)),
      h('p', null,
        '选择已有提交的 Git 仓库。选择子文件夹时，将打开所属仓库的根目录。', h('br'),
        h('span', { className: 'project-requirements' },
          h('span', null, 'Git版本需不低于2.31.0'),
          h('span', null, '温馨提示：网页端修复缺陷仅通过使用Codex CLI完成'))),
      h('form', { onSubmit: event => { event.preventDefault(); if (folder.trim()) open(folder) } },
        h('input', { ref: input, value: folder, onChange: event => { setFolder(event.target.value); setError('') },
          disabled: busy, placeholder: '粘贴本机文件夹路径', 'aria-label': '项目路径', autoComplete: 'off', spellCheck: false }),
        h('button', { type: 'submit', disabled: busy || !folder.trim(), className: 'bf-btn bf-btn--primary' }, '打开')),
      h('button', { className: 'browse-project', disabled: busy, onClick: () => open() }, icon('folder'), '选择文件夹…'),
      error && h('div', { role: 'alert', className: 'project-error' }, error),
      message && h('div', { role: 'status' }, message),
      projects.length > 0 && h('div', { className: 'recent-projects' },
        h('div', { className: 'project-heading' },
          h('strong', null, running.some(item => !paths.includes(item)) ? (paths.length ? '已打开和最近项目' : '已打开的项目') : '最近项目'),
          paths.length > 0 && h('button', { disabled: busy, onClick: () => { save([]); setPaths([]) } }, '清空记录')),
        h('div', { className: 'recent-list' }, projects.map(item =>
          h('button', { className: 'recent-item', key: item, title: item, disabled: busy,
            'aria-current': item === cwd ? 'true' : undefined, onClick: () => open(item) },
          icon('folder'), h('span', null, h('b', null, nameOf(item)), h('small', null, item)),
          item === cwd && icon('check'))))))
  }

  function ProjectPicker({ cwd = '', disabled, focusHome }) {
    const trigger = useRef(null)
    const dialog = useRef(null)
    const [visible, setVisible] = useState(false)
    useEffect(() => {
      if (!visible) return
      const el = dialog.current
      const position = () => {
        const rect = trigger.current.getBoundingClientRect()
        el.style.left = Math.max(10, Math.min(rect.left, innerWidth - el.offsetWidth - 10)) + 'px'
        el.style.top = Math.max(10, Math.min(rect.bottom + 6, innerHeight - el.offsetHeight - 10)) + 'px'
      }
      el.showModal()
      position()
      const observer = new ResizeObserver(position)
      observer.observe(el)
      window.addEventListener('resize', position)
      return () => {
        observer.disconnect()
        window.removeEventListener('resize', position)
      }
    }, [visible])
    return h(React.Fragment, null,
      h('div', { className: 'project-switch' },
        h('span', null, icon('computer'), '此计算机'),
        h('button', { ref: trigger, title: cwd || '选择项目', disabled,
          'aria-label': cwd ? '切换项目，当前为 ' + nameOf(cwd) : '选择项目',
          'aria-haspopup': cwd ? 'dialog' : undefined, 'aria-expanded': cwd ? visible : undefined,
          onClick: focusHome || (() => setVisible(true)) },
        icon('folder'), h('b', null, cwd ? nameOf(cwd) : '选择项目'), cwd && icon('down'))),
      visible && h('dialog', { ref: dialog, className: 'project-dialog', 'aria-label': '切换项目',
        onClose: () => setVisible(false), onClick: e => { if (e.target === dialog.current) dialog.current.close() } },
      h(ProjectForm, { cwd, onClose: () => dialog.current.close() })))
  }

  function Home({ title }) {
    const input = useRef(null)
    return h('div', { className: 'bf-root web-home' },
      h('header', { className: 'bf-head' },
        h('div', { className: 'bf-row bf-row--tight' },
          h('img', { src: 'icon.svg', width: 32, height: 32, alt: '' }),
          h('span', { className: 'bf-title' }, title),
          h(ProjectPicker, { focusHome: () => input.current.focus() }))),
      h('div', { className: 'bf-scroll' }, h(ProjectForm, { input })))
  }
  window.GitBugfixWeb = { Home, ProjectPicker }
})()
