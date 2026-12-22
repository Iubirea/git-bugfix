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
| 模型、会话 | codex.js、lib/codex-client.js、lib/interactive.js、lib/conversation.js | 先保存会话 ID 再分发后续事件，不重复执行已产生副作用的请求。 |
| 错误追踪 | lib/errors.js、errors-client.js | 由启动入口选择日志目录。仅向本机后台传递日志位置，浏览器不指定任意写入路径。 |

## ChatGPT 原生插件

插件的 mcp.json 以 stdio 启动 bugfix.mjs mcp。技能也能通过 bugfix.mjs native 调用同一个本地项目服务。原生管理页使用 ?native=1，网页入口和普通 open 命令继续使用原来的 Codex 流程。原生管理页不查询 Codex 模型或轮询 Codex 线程。

lib/native-mcp.js 只提供列表、追加、接手和回报。lib/native.js 管理每个缺陷的归属、并行名额、分支与工作区检查。宿主命令提供 CODEX_THREAD_ID 时按该标识绑定。共享的 MCP 服务使用每项任务独立生成的随机续接凭据，保留在原会话中，无法证明调用者的 ChatGPT 账号或线程身份。仅在项目状态中保存归属摘要，轮次 ID 随进程失效。服务中断后在原会话重新接手。解除绑定会使旧回报失效，无法中止客户端的命令。

ChatGPT 使用获准的本地工具修改和测试。工作台只接收主动回报的公开摘要，测试信息来自宿主，文件差异由 Git 读取。原生任务仅手动应用，已应用后保留工作区供后续增量修改。禁止把原生任务回退到网页 CLI。未接手的缺陷仍可在网页正常启动。

## Codex 线程互通

项目服务按需启动长驻读取连接，线程绑定保存在缺陷的 `desktopThreadId` 和 `threadCwd`。对话接口按轮次分页，按公开条目生成增量响应。客户端生成的新轮次在详情页轮询、切回窗口及列表轮询时检查。已处理的轮次记录为 `lastThreadTurnId`，避免反复处理相同结果。合入后保留绑定工作区，以便两端续聊。

Codex 0.179.0 的 stdio 实例可能在取消订阅后继续持有写锁。并发写操作共用一个连接，空闲 3 秒后关闭以便另一端接手。私有进程无法跨端实时转交审批。连接共享 daemon 时可指定 `GIT_BUGFIX_CODEX_SOCKET`。跨进程读取以公开 RPC 为主，未加载线程缺失的设置、活动事件和用量从 Codex 自己的 sessions 目录末尾补充。禁止将原始事件、命令输出或推理内容发给浏览器。

详情页用带游标的长轮询订阅更新。同线程的页面共用一个短时文件监听器，RPC 通知和文件变化都会结束等待，超时后重新核对线程与队列。详情输入由工作台的 CLI 执行，审批与停止留在详情。续聊只允许恢复原线程。客户端占用时阻止发送，释放后由用户手动重试。读到外部轮次后只同步工作区变化，等待人工应用。客户端自行发送或排队的消息由客户端执行，工作台同步进度与待审批文件名，不代答。未完成轮次可能被独立进程临时读为 interrupted，需结合完成时间、任务事件和 Windows 写锁判断，不能因长时间无输出判定停止。

网页首发和续聊使用请求 ID，在派发前写入缺陷的 `messageReceipts`，完成后记录原轮次 ID。缺少回执时不重放。设置页通过 `codex-defaults` 提交用户层版本、模型和思考强度，服务端校验目录和版本，写入后核对用户层与项目有效值。详见[第一阶段复核](PHASE_ONE_VERIFICATION.md)。

本机已安装 Codex CLI 时，在 PowerShell 中设置 `$env:BUGFIX_TEST_CODEX='1'` 后执行 `node --test build/test/phase-one.test.mjs build/test/thread-interop.test.mjs`。测试使用临时 Git 仓库、隔离的 CODEX_HOME 和本机 Responses 模拟服务。

## 改完如何验证

从仓库根目录运行 `node build/smoke.mjs`。完整回归按 README 执行。变动入口文件、动态导入或静态资源时，同步检查 `build/release/make.mjs` 的入口替换和资源清单。源代码测试通过后仍要分别检查三种发布方式。旧版 Python 脚本与新版插件包存在同名覆盖风险，验证时使用隔离输出目录。
