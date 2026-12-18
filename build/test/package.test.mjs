import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))

test('Windows 打包菜单从代码页 936 启动时能显示中文并按 0 退出', {skip:process.platform!=='win32'}, () => {
  const result = spawnSync(process.env.ComSpec, ['/d', '/c', 'chcp 936 >nul && (echo 0|package.bat)'], {
    cwd:root,
    encoding:'utf8',
    windowsHide:true,
    timeout:10000,
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.equal(result.stderr, '')
  assert.match(result.stdout, /0\. 退出\r?\n请选择 \[1\/2\/3\/0\] 0/)
})

test('Windows 打包菜单使用 npm 准备的本地 Node 生成免安装网页版', {skip:process.platform!=='win32'}, t => {
  const cwd = mkdtempSync(join(tmpdir(), 'bugfix-package-'))
  t.after(() => rmSync(cwd, {recursive:true, force:true, maxRetries:3}))
  const release = join(cwd, 'build', 'release')
  const localNode = join(release, 'node_modules', 'node-win-x64', 'bin', 'node.exe')
  mkdirSync(dirname(localNode), {recursive:true})
  copyFileSync(join(root, 'package.bat'), join(cwd, 'package.bat'))
  copyFileSync(join(root, 'build', 'release', 'package.cmd'), join(release, 'package.cmd'))
  copyFileSync(process.execPath, localNode)
  writeFileSync(join(cwd, 'npm.cmd'), '@echo off\r\necho npm %*\r\nexit /b 0\r\n')
  writeFileSync(join(release, 'make.mjs'), 'console.log(JSON.stringify([process.argv[2], process.execPath]))\n')

  const result = spawnSync(process.env.ComSpec, ['/d', '/c', 'echo 2|package.bat'], {
    cwd,
    encoding:'utf8',
    windowsHide:true,
    timeout:10000,
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stdout + result.stderr)
  const output = result.stdout.split(/\r?\n/)
  assert.ok(output.some(line => line.startsWith('npm ci ')), result.stdout)
  assert.ok(output.includes(JSON.stringify(['2', localNode])), result.stdout)
})
