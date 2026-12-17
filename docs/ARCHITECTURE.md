# Git Bugfix 架构和修改指南

## 入口和数据流

独立网页由 `web/launch.mjs` 启动本机网关 `web/server.mjs`。桌面版由 `desktop/launch.mjs` 或插件直接调用 `bugfix.mjs`。发布版通过 `build/release/entry.mjs` 分派安装、网页和 CLI 命令。

两条路径共用 `desktop/plugins/git-bugfix/skills/bugfix/scripts/` 下的项目服务。网页入口按标签页的项目地址转发请求。CLI 负责按真实 Git 根目录找到或启动项目服务。每个项目服务持有自己的会话凭证，关闭网页网关不会强行结束仍在修复的任务。

## Boundaries · 模块边界

| 需要修改的功能 | 首先查看 | 约束 |
| --- | --- | --- |
| 选择项目、切换页面 | web/picker.js、web/server.mjs | 仅本机，同源校验后再处理写请求。不可用最近一次选择覆盖其他标签页的项目。 |
| 工作台交互 | client.js、theme.css | 通过接口读写，浏览器不能直接运行 Git 命令或读取凭据。 |
| 项目 API | server.js、index.js | 校验会话前缀、来源、参数和上传大小。返回给前端的错误不附加服务器堆栈。 |
| 任务生命周期 | lib/fixer.js、lib/concurrency.js | 先取得并行名额，再操作独立 worktree。等待最终保存和名额释放后才能清理。 |
| 仓库与持久化 | lib/git.js、lib/state.js、lib/paths.js | 限制在授权仓库内。不得自动推送远端。项目数据放在 .codex-git-bugfix，不能作为程序日志目录。 |
| 模型、会话 | codex.js、lib/interactive.js、lib/openai.js | 先保存会话 ID 再分发后续事件，不重复执行已产生副作用的请求。 |
| 错误追踪 | lib/errors.js、errors-client.js | 由启动入口选择日志目录。仅向本机后台传递日志位置，浏览器不指定任意写入路径。 |

## 改完如何验证

从仓库根目录运行 `node build/smoke.mjs`。完整回归按 README 执行。变动入口文件、动态导入或静态资源时，同步检查 `build/release/make.mjs` 的入口替换和资源清单。源代码测试通过后仍要分别检查三种发布方式。旧版 Python 脚本与新版插件包存在同名覆盖风险，验证时使用隔离输出目录。
