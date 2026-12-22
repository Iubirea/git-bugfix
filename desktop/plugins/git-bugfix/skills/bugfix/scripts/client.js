(() => {
    const h = React.createElement
    const web = window.GitBugfixWeb
    const nativeView = !web && window.location?.search === '?native=1'
    const executionNotice = nativeView
      ? '模型、权限和审批由 ChatGPT 原生会话管理。仅在可信项目中运行。'
      : '优先使用本机 Codex CLI，无法调用时使用 .codex 中的 API Key（可能单独计费）。仅在可信项目中运行，相关代码和缺陷内容会提供给模型。'
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    /** Locale namespace for this plugin's browser copy. */
    const NS = 'bugfix'
    /** Conversation View id (the tab key). */
    const VIEW_ID = 'bugfix'
    /** Right-sidebar tab type implementation id. */
    const DIFF_ID = 'git-bugfix/diff'
    /** Right-sidebar tab kind `ctx.sidebarRight.openTab()` opens. */
    const DIFF_KIND = 'bugfix-diff'
    /** Local keys where remembered tab parameters survive a page reload. */
    const TAB_PARAMS_KEY = 'git-bugfix:tab-params:v1'
    const TAB_PARAMS_LIMIT = 40
    /** How many changed files one defect block lists before truncating. */

    /** Authenticated Host routes. */
    const API = {
      state: 'api/git-bugfix/state',
      native: 'api/git-bugfix/native',
      models: 'api/git-bugfix/models',
      approval: 'api/git-bugfix/approval',
      import: 'api/git-bugfix/import',
      importFolder: 'api/git-bugfix/import-folder',
      importText: 'api/git-bugfix/import-text',
      edit: 'api/git-bugfix/edit',
      attachment: 'api/git-bugfix/attachment',
      appendDescription: 'api/git-bugfix/append-description',
      fix: 'api/git-bugfix/fix',
      continue: 'api/git-bugfix/continue',
      retry: 'api/git-bugfix/retry',
      batch: 'api/git-bugfix/batch',
      stop: 'api/git-bugfix/stop',
      merge: 'api/git-bugfix/merge',
      applyAll: 'api/git-bugfix/apply-all',
      mergeContinue: 'api/git-bugfix/merge/continue',
      mergeAbort: 'api/git-bugfix/merge/abort',
      mergeAiResolve: 'api/git-bugfix/merge/ai-resolve',
      integrate: 'api/git-bugfix/integrate',
      integrationReset: 'api/git-bugfix/integration/reset',
      discard: 'api/git-bugfix/discard',
      markFixed: 'api/git-bugfix/mark-fixed',
      delete: 'api/git-bugfix/delete',
      withdraw: 'api/git-bugfix/withdraw',
      cleanupRetry: 'api/git-bugfix/cleanup/retry',
      cleanupOpen: 'api/git-bugfix/cleanup/open',
      cleanupDismiss: 'api/git-bugfix/cleanup/dismiss',
      settings: 'api/git-bugfix/settings',
      codexDefaults: 'api/git-bugfix/codex-defaults',
      rescan: 'api/git-bugfix/rescan',
      importSkillFolder: 'api/git-bugfix/skills/import-folder',
      importSkillFile: 'api/git-bugfix/skills/import-file',
      briefRefresh: 'api/git-bugfix/brief/refresh',
      clear: 'api/git-bugfix/clear',
      diff: 'api/git-bugfix/diff',
      conflictFile: 'api/git-bugfix/conflict-file',
      activity: 'api/git-bugfix/activity',
      conversation: 'api/git-bugfix/conversation',
      mentions: 'api/git-bugfix/mentions',
      message: 'api/git-bugfix/message',
      followUp: 'api/git-bugfix/follow-up',
      threadSettings: 'api/git-bugfix/thread-settings',
      interrupt: 'api/git-bugfix/interrupt',
    }

    /** Simplified Chinese dictionary (key-set source of truth). */
    const zh = {
      'view.label': 'Bug 自动修复',
      'page.title': 'Git 缺陷修复台',
      'repo.label': '仓库',
      'repo.branch': '分支',
      'repo.detached': '游离 HEAD',
      'toolbar.settings': '设置',
      'toolbar.hideSettings': '收起设置',
      'toolbar.import': '导入表格 (Excel/CSV)',
      'toolbar.importText': '文字导入',
      'toolbar.importTextHint': '直接输入或粘贴问题描述，追加到待修复列表（不影响已有缺陷）',
      'toolbar.rescan': '重新扫描仓库',
      'toolbar.refresh': '刷新',
      'toolbar.importHint': '选择 .xlsx 或 .csv 缺陷列表文件（只需包含描述/标题列即可）',
      'toolbar.importFolder': '导入文件夹',
      'toolbar.importFolderHint': '按缺陷导出文件夹导入：读取缺陷表格并把 attachments/Bug_<序号>/ 下的截图与附件挂到对应缺陷',
      'folder.title': '从导出文件夹导入',
      'folder.hint': '填写缺陷导出文件夹的本机路径（由宿主直接读取，不受上传大小限制）。文件夹里应有缺陷表格（如 缺陷列表.xlsx）以及 attachments/Bug_<序号>_… 目录。',
      'folder.pathLabel': '导出文件夹路径',
      'folder.pathPlaceholder': '例如 C:\\Users\\me\\Desktop\\缺陷导出_20261201',
      'folder.empty': '请先填写导出文件夹路径',
      'folder.submit': '开始导入',
      'folder.cancel': '取消',
      'folder.importing': '正在读取文件夹并复制附件…',
      'notice.folderImported': '已从 {folder} 导入缺陷：新增 {added}、更新 {updated}、移除 {removed}；附件 {attachments} 个',
      'notice.folderSkipped': '有 {count} 个附件未导入：{list}',
      'bug.attachmentOpen': '打开附件',
      'settings.title': '修复设置',
      'settings.required': '请先在设置中选择本项目的本地基线分支。',
      'settings.save': '保存设置',
      'settings.saved': '设置已保存',
      'settings.dirty': '有未保存的修改',
      'settings.baseBranch': '基线分支 *',
      'settings.baseBranchHint': '修复从这个本地分支的最新提交开始；不涉及远端。选中的分支不必是当前检出的分支。',
      'settings.baseBranchPlaceholder': '请选择本地分支',
      'settings.branchCurrent': '（当前检出）',
      'settings.branchElsewhere': '（其它工作区检出）',
      'settings.noBranches': '没有读取到本地分支。请确认目录是 Git 仓库，或点「重新扫描仓库」后重试。',
      'settings.briefTitle': 'AI 项目上下文记忆（本轮缓存）',
      'settings.briefCached': '已缓存（{time}，供同轮 AI 修复复用，合并或放弃 bug-fix 分支后自动失效）',
      'settings.briefEmpty': '尚未生成（本轮首次修复时自动提取并注入给 AI，避免重复排查目录）',
      'settings.briefRefresh': '重新提取上下文',
      'settings.commitTemplate': '提交注释模板',
      'settings.commitTemplateHint': '修复提交按此模板生成；留空使用默认：{template}。占位符：{id} {title} {summary} {severity} {state} {link} {date}',
      'settings.commitPreview': '预览：',
      'settings.autoApply': '自动应用到项目基线分支',
      'settings.autoApplyHint': '修复成功后自动将任务提交 cherry-pick 到本项目的基线分支。关闭后可手动确认应用。仅本地提交，不推送。',
      'settings.verify': '修复后编译验证',
      'settings.verifyHint': '开启后每个缺陷修完会按仓库 skill 流程编译验证，速度明显变慢；默认关闭。遇到权限/沙箱拒绝会暂停为「待补充」。',
      'settings.composer': '编辑器',
      'settings.showContextUsage': '显示上下文使用情况',
      'settings.showContextUsageHint': '查看当前聊天距离上下文上限还有多少空间',
      'settings.followUpMode': '后续消息处理方式',
      'settings.followUpModeHint': '在 AI 运行时将后续消息加入队列，或引导当前运行。按 Ctrl+↵ 可对单条消息执行相反操作',
      'chat.queue': '排队',
      'chat.steer': '引导',
      'chat.cancelQueue': '删除排队消息',
      'chat.followUpHint': '发送按钮 → {mode}　Ctrl+↵ → {opposite}',
      'chat.context': '上下文窗口：',
      'chat.percent': '{used}% 已用（剩余 {remaining}%）',
      'chat.tokens': '已用 {used} tokens，共 {max}',
      'chat.unavailable': '暂未获取上下文用量',
      'chat.unknown': '未知',
      'chat.compactions': '已自动压缩 {count} 次',
      'settings.diagnoseMode': '排查策略',
      'settings.diagnoseAskFirst': '及时追问（省 Token，推荐）',
      'settings.diagnoseThorough': '深度排查（尽量独立修完）',
      'settings.diagnoseModeHint': '「及时追问」会在 ≤15 步发现缺信息/有歧义时立刻暂停提问，大幅降低 Token 消耗；「深度排查」允许充分交叉验证后再决定是否提问。',
      'settings.subagentProvider': '执行引擎',
      'settings.subagentProviderCodex': 'Codex CLI 子智能体（codex）',
      'settings.subagentProviderHint': '使用本机 Codex CLI 登录与额度。修复时会向模型提供相关代码和缺陷内容。',
      'settings.parallel': '并行数',
      'settings.parallelHint': '所有项目同时修复的缺陷总数上限，1 表示逐一修复（最多 8）',
      'settings.skill': '缺陷修复 skill',
      'settings.skillHint': '读取项目和当前用户全局的 .agents/skills、.codex/skills。新增后请点右上角“刷新”。',
      'settings.skillNone': '不使用 skill',
      'settings.invalidBranch': '请选择一个基线分支',
      'settings.invalidParallel': '并行数需为 1–8 的整数',
      'setup.title': '开始前先完成设置',
      'setup.detail': '请在设置中选择本项目的基线分支。手动和自动应用都使用该本地分支。',
      'integration.title': '本地 bug-fix 分支',
      'integration.branchMissing': '分支不存在',
      'integration.baseLabel': '基于',
      'integration.applied': '已合入 {count} 个修复',
      'integration.merge': '合并 bug-fix 分支到基线分支',
      'integration.merging': '正在合并…',
      'integration.mergeHint': '把整个 bug-fix 分支用 git merge --no-ff 合并到基线分支（仅本地，不推送）；冲突可继续/中止。',
      'integration.mergedAt': '已合并到 {branch}',
      'integration.mergeDone': '已把 bug-fix 分支合并到基线分支（本地提交，未推送）',
      'integration.reset': '放弃 bug-fix 分支',
      'integration.resetConfirm': '确认放弃',
      'integration.resetCancel': '取消',
      'integration.resetHint': '会删除本地 bug-fix 分支及其工作区，已合入的修复提交将丢失（缺陷回到「修复完成」，可重新合入）。',
      'integration.resetDone': '已放弃 bug-fix 分支',
      'integration.none': '修复完成后可逐条或全部应用到项目基线分支，仅本地提交，不推送。',
      'integration.mergeConflictTitle': 'bug-fix 分支合并冲突：需要人工解决',
      'integration.mergeConflictDetail': '把 bug-fix 分支合并到基线分支 {branch} 时产生冲突。请在下方目录解决冲突文件，然后点击「继续合并」；或中止本次合并。',
      'action.applyAll': '全部应用到基线分支 ({count})',
      'progress.applyAll': '正在批量应用到基线分支…',
      'progress.apply': '正在应用到基线分支…',
      'progress.markFixed': '正在标记为已修复…',
      'notice.appliedAll': '已将全部待应用修复提交到本地基线分支',
      'action.startAll': '自动修复',
      'action.stop': '停止修复',
      'action.stopping': '正在停止…',
      'action.fix': '修复',
      'action.retry': '重新修复',
      'action.retryConfirm': '确认重新修复',
      'action.retryCancel': '取消',
      'action.retryHintChanges': '确认后将删除本轮工作区和未合入的改动，清空对话详情和聊天附件，并初始化新会话。缺陷自身附件保留。',
      'action.merge': '应用到基线分支',
      'action.mergeHint': '提交工作区改动（跳过 bin、obj 等构建产物），再 cherry-pick 到本地基线分支，不推送。',
      'action.discard': '丢弃修复',
      'action.markFixed': '标记已修复',
      'action.delete': '删除',
      'action.confirmDelete': '确认删除',
      'action.cancelDelete': '取消',
      'action.confirmDiscard': '确认丢弃',
      'action.cancelDiscard': '取消',
      'action.withdraw': '撤回重修',
      'action.withdrawConfirm': '确认撤回',
      'action.withdrawCancel': '取消',
      'action.withdrawHint': '撤回本地 bug-fix 分支上的修复，清空对话详情和聊天附件，并初始化新会话。',
      'action.clear': '清空列表',
      'action.clearConfirm': '确认清空',
      'action.clearCancel': '取消',
      'action.detail': '展开详情',
      'action.hideDetail': '收起详情',
      'action.appendDesc': '补充描述',
      'action.appendDescSave': '追加到描述',
      'action.editDesc': '编辑描述',
      'action.editDescSave': '保存修改',
      'action.expand': '展开',
      'action.collapse': '折叠',
      'action.liveView': '实时进度',
      'action.hideLiveView': '收起进度',
      'action.continue': '继续修复',
      'action.continueHint': '支持直接在输入框内 Ctrl+V 粘贴截图补充说明',
      'status.idle': '待修复',
      'status.preparing': '准备中',
      'status.running': '修复中',
      'status.question': '待补充',
      'status.done': '修复完成',
      'status.applied': '已合入 bug-fix 分支',
      'status.merged': '已本地提交',
      'status.resolved': '已修复(人工)',
      'status.conflict': '合并冲突',
      'status.pending': '待应用',
      'status.failed': '修复失败',
      'status.stopped': '已停止',
      'status.discarded': '已丢弃',
      'counts.done': '完成 {count}',
      'counts.applied': '已合入分支 {count}',
      'counts.question': '待补充 {count}',
      'counts.failed': '失败 {count}',
      'counts.idle': '待修复 {count}',
      'counts.merged': '已本地提交 {count}',
      'counts.resolved': '已标记修复 {count}',
      'counts.pending': '待应用 {count}',
      'counts.conflict': '冲突 {count}',
      'counts.running': '进行中 {count}',
      'counts.stopped': '已停止 {count}',
      'batch.running': '正在自动修复：{done}/{total} 个缺陷已处理（并行 {parallel}）',
      'batch.hint': '每个缺陷在独立的本地 Git worktree 中修复；失败或等待补充不会中断其它缺陷。',
      'batch.finished': '批量修复结束：完成 {done}、已合入分支 {applied}、已合并 {merged}、待补充 {question}、失败 {failed}、待合入 {pending}、已停止 {stopped}',
      'batch.none': '没有可自动修复的缺陷；自动修复只处理「待修复」状态的缺陷',
      'batch.scopeAll': '自动修复（全部待修复 {count}）',
      'batch.scopeFiltered': '自动修复（筛选后 {count}）',
      'batch.startHint': '按当前设置启动待修复缺陷；每个缺陷在独立 Git worktree 中修复，互不阻塞',
      'search.placeholder': '搜索缺陷编号 / 概述',
      'filter.status': '状态',
      'filter.all': '全部',
      'filter.pending': '待修复',
      'filter.running': '进行中',
      'filter.question': '待补充',
      'filter.done': '完成',
      'filter.applied': '已合入分支',
      'filter.failed': '失败',
      'filter.merged': '已本地提交',
      'filter.resolved': '已修复(人工)',
      'filter.pendingApply': '待应用',
      'filter.conflict': '合并冲突',
      'filter.stopped': '已停止',
      'empty.loading': '正在读取仓库…',
      'empty.notGitTitle': '当前目录不是 Git 仓库',
      'empty.notGitDetail': '缺陷自动修复要求当前会话的工作目录位于一个 Git 仓库中。请切换到目标仓库的会话后再打开这个页签。',
      'empty.noBugs': '还没有缺陷',
      'empty.noBugsDetail': '点击右上角「导入表格 (Excel/CSV)」或「文字导入」添加待修复缺陷（表格只需包含描述/标题列即可）。',
      'empty.noMatch': '没有匹配当前筛选条件的缺陷。',
      'empty.errorTitle': '读取失败',
      'empty.cwd': '当前目录',
      'empty.cwdUnknown': '无法读取当前会话的工作目录；请确认会话已经打开，然后刷新页面。',
      'bug.noId': '无编号',
      'bug.severity': '严重程度',
      'bug.state': '缺陷状态',
      'bug.creator': '创建人',
      'bug.registeredAt': '登记时间',
      'bug.requirement': '关联需求',
      'bug.plan': '测试计划',
      'bug.files': '修改文件',
      'bug.cause': '原因',
      'bug.change': '修改',
      'bug.filesTruncated': '仅显示前 {shown} 个，共 {count} 个',
      'bug.verificationPass': '编译通过',
      'bug.verificationFail': '编译失败',
      'bug.verificationNone': '未验证',
      'bug.summary': '修复摘要',
      'bug.waiting': '待处理',
      'status.queued': '排队中',
      'bug.processing': '处理中',
      'bug.baseBranch': '基线分支',
      'bug.attempt': '第 {count} 次尝试',
      'bug.elapsed': '已用时 {time}',
      'bug.filesCount': '{count} 个文件',
      'bug.diffHint': '点击文件在差异窗口查看差异',
      'bug.guidanceTitle': '你的补充要求',
      'bug.questionTitle': 'AI 需要你确认',
      'bug.guidancePlaceholder': '写下你的想法或要求，AI 会在同一工作区继续修复…',
      'bug.guidanceEmpty': '请先填写你的想法或要求',
      'bug.appendDescPlaceholder': '补充复现步骤、报错日志或修改要求，会直接追加到该缺陷的描述中…',
      'bug.appendDescEmpty': '请先填写要补充的描述内容',
      'notice.descAppended': '已补充缺陷 {id} 的描述',
      'notice.edited': '已更新缺陷 {id} 的描述',
      'bug.editTitleLabel': '问题概述 *',
      'bug.editAnalysisLabel': '详细描述（支持 Ctrl+V 粘贴截图）',
      'bug.editTitleEmpty': '问题概述不能为空',
      'bug.imagesLabel': '缺陷截图（{count}/4，丢弃修复后保留）',
      'bug.pasteImageHint': '支持在输入框内 Ctrl+V 粘贴截图（最多 4 张，单张 ≤4MB）',
      'bug.autoApplyOff': '自动应用已关闭，检查改动后请点击「应用到基线分支」。',
      'bug.liveTitle': '只读进度（工作区实时改动）',
      'bug.liveNoChanges': 'AI 正在分析或读取代码，暂未产生文件改动…',
      'bug.livePhasePreparing': '正在准备隔离工作区与提示词…',
      'bug.livePhaseRunning': 'AI 正在排查与修改中…',
      'bug.liveSteerPlaceholder': '需要中途补充细节或纠正方向？写在这里并点击「补充并继续」，会保留已有改动在同一工作区继续…',
      'action.steer': '补充并继续',
      'merge.title': '合入 bug-fix 分支冲突：需要人工解决',
      'merge.detail': '缺陷 {id} 的修复合入本地 bug-fix 分支 {branch} 时产生冲突。请在下方目录解决冲突文件，然后点击「继续合并」；或中止本次合入。',
      'merge.dir': '处理目录',
      'merge.files': '冲突文件',
      'merge.filesCount': '冲突文件（{count} 个，点击差异窗口查看）',
      'merge.showAllFiles': '展开全部 {count} 个',
      'merge.hideExtraFiles': '收起文件列表',
      'merge.showMessage': '查看 Git 报错详情',
      'merge.hideMessage': '收起详情',
      'merge.aiResolve': 'AI 解决冲突',
      'merge.aiResolving': 'AI 正在解决…',
      'merge.aiGuidancePlaceholder': '可选：输入对 AI 解决冲突的指导意见（如保留双方逻辑 / 以某方为准）',
      'merge.continue': '继续合并',
      'merge.abort': '中止合并',
      'notice.imported': '导入完成：{name}',
      'notice.importedCounts': '新增 {added}、更新 {updated}、移除 {removed}（已存在的缺陷保留原修复状态）',
      'notice.textImported': '已追加待修复项 {id}',
      'import.mode': '导入方式',
      'import.replace': '覆盖导入',
      'import.append': '追加导入',
      'textImport.title': '文字导入',
      'textImport.summaryLabel': '问题概述（可选）',
      'textImport.summaryPlaceholder': '留空则自动截取正文第一行',
      'textImport.contentLabel': '问题描述 / 排查内容 *',
      'textImport.contentPlaceholder': '粘贴报错日志、问题现象、排查或修改要求…',
      'textImport.empty': '请先输入问题描述或概述',
      'textImport.submit': '添加到列表',
      'textImport.cancel': '取消',
      'notice.batchStarted': '已开始自动修复',
      'notice.stopped': '已请求停止所有修复',
      'notice.merged': '缺陷 {id} 已应用到本地基线分支 {branch}，未推送',
      'notice.integrated': '已把 bug-fix 分支合并到基线分支（本地提交，未推送）',
      'notice.continued': '已继续合并',
      'notice.aborted': '已中止合并，可重试应用',
      'notice.workerOutdated': '项目服务版本过旧，操作未执行。请等待当前任务结束后重新打开项目，再确认操作。',
      'notice.resetFailed': '项目服务未返回新会话，请重新打开项目并检查缺陷状态。',
      'notice.discarded': '已丢弃缺陷 {id} 的修复并清空对话详情',
      'notice.markedFixed': '已将 {id} 标记为已修复',
      'notice.deleted': '已删除 {id}',
      'notice.stoppedOne': '已请求停止 {id}',
      'notice.withdrawn': '已从 bug-fix 分支撤回缺陷 {id}，可补充描述后重新修复',
      'notice.cleared': '已清空缺陷列表',
      'cleanup.title': '部分临时目录或分支清理失败',
      'cleanup.hint': '以下 worktree 目录或分支可能被其他程序占用，可打开目录检查后点击「重试清理」：',
      'cleanup.open': '打开目录',
      'cleanup.retry': '重试清理',
      'cleanup.dismiss': '忽略提示',
      'notice.cleanupRetried': '已重新尝试清理',
      'notice.cleanupDismissed': '已忽略清理提示',
      'notice.started': '已开始修复',
      'notice.retried': '已重新开始修复',
      'notice.continuedFix': '已继续修复，AI 正在处理你的补充要求',
      'notice.settingsSaved': '设置已保存',
      'notice.rescanned': '已重新扫描仓库',
      'notice.briefRefreshed': '已重新提取本轮 AI 项目上下文',
      'error.title': '操作失败',
      'error.dismiss': '知道了',
      'error.staleTitle': '状态可能已过期',
      'error.staleAction': '重新读取',
      'hint.dirtyMerge': '合并前要求主工作区干净；请先提交或暂存自己的改动。',
      'diff.title': '缺陷改动',
      'diff.loading': '正在加载改动…',
      'diff.error': '加载改动失败：{message}',
      'diff.missing': '该文件没有可显示的差异。',
      'diff.binary': '二进制文件，无法显示文本对比。',
      'diff.noParams': '缺少页签参数，请从缺陷列表重新打开文件。',
      'diff.context': '缺陷 {id}',
      'diff.conflictContext': '合并冲突预览',
      'diff.truncated': '文件较大，仅预览前 256KB',
      'diff.added': '+{count}',
      'diff.deleted': '−{count}',
    }

    /** English dictionary, checked complete against the Chinese key set. */
    const en = {
      'view.label': 'Auto Bug Fix',
      'page.title': 'Automated Bug-Fix Workbench',
      'repo.label': 'Repository',
      'repo.branch': 'Branch',
      'repo.detached': 'detached HEAD',
      'toolbar.settings': 'Settings',
      'toolbar.hideSettings': 'Hide settings',
      'toolbar.import': 'Import Excel / CSV',
      'toolbar.importText': 'Add text issue',
      'toolbar.importTextHint': 'Type or paste an issue to append to the fix list without replacing existing defects',
      'toolbar.rescan': 'Rescan repository',
      'toolbar.refresh': 'Refresh',
      'toolbar.importHint': 'Pick a .xlsx or .csv defect list (only a title/description column is required)',
      'toolbar.importFolder': 'Import folder',
      'toolbar.importFolderHint': 'Import a defect export folder: read its workbook and attach the files under attachments/Bug_<id>/ to each defect',
      'folder.title': 'Import a defect export folder',
      'folder.hint': 'Type the local path of the export folder (the Host reads it directly, so there is no upload size limit). The folder should contain a workbook such as 缺陷列表.xlsx plus attachments/Bug_<id>_… directories.',
      'folder.pathLabel': 'Export folder path',
      'folder.pathPlaceholder': 'e.g. C:\\Users\\me\\Desktop\\defects_20261201',
      'folder.empty': 'Enter the export folder path first',
      'folder.submit': 'Start import',
      'folder.cancel': 'Cancel',
      'folder.importing': 'Reading the folder and copying attachments…',
      'notice.folderImported': 'Imported from {folder}: added {added}, updated {updated}, removed {removed}; {attachments} attachments',
      'notice.folderSkipped': '{count} attachments were skipped: {list}',
      'bug.attachmentOpen': 'Open attachment',
      'settings.title': 'Fix settings',
      'settings.required': 'Choose a local base branch in this project’s settings.',
      'settings.save': 'Save settings',
      'settings.saved': 'Settings saved',
      'settings.dirty': 'Unsaved changes',
      'settings.baseBranch': 'Base branch *',
      'settings.baseBranchHint': 'Fixes start from this local branch’s latest commit. No remote is involved, and it does not need to be the checked-out branch.',
      'settings.baseBranchPlaceholder': 'Choose a local branch',
      'settings.branchCurrent': ' (checked out here)',
      'settings.branchElsewhere': ' (checked out elsewhere)',
      'settings.noBranches': 'No local branches were read. Make sure this directory is a Git repository, then click "Rescan repository" and try again.',
      'settings.briefTitle': 'AI project context cache (this round)',
      'settings.briefCached': 'Cached ({time}, reused by AI across this round; clears on merge or abandon)',
      'settings.briefEmpty': 'Not generated yet (auto-extracted for AI on first fix of this round)',
      'settings.briefRefresh': 'Regenerate context',
      'settings.commitTemplate': 'Commit message template',
      'settings.commitTemplateHint': 'Each fix commit is rendered from this template; leave it empty for the default: {template}. Placeholders: {id} {title} {summary} {severity} {state} {link} {date}',
      'settings.commitPreview': 'Preview: ',
      'settings.autoApply': 'Automatically apply to the project base branch',
      'settings.autoApplyHint': 'Cherry-pick successful fixes onto this project’s base branch. Turn off to review and apply manually. All commits stay local.',
      'settings.verify': 'Build verification after each fix',
      'settings.verifyHint': 'When on, each fix follows the repository skill to build and verify. Slower; off by default. Permission/sandbox denials pause the defect as Needs input.',
      'settings.composer': 'Editor',
      'settings.showContextUsage': 'Show context usage',
      'settings.showContextUsageHint': 'See how much space remains in the current chat’s context window.',
      'settings.followUpMode': 'Follow-up messages',
      'settings.followUpModeHint': 'Queue messages while AI is running or steer the current run. Press Ctrl+↵ to switch for a single message.',
      'chat.queue': 'Queue',
      'chat.steer': 'Steer',
      'chat.cancelQueue': 'Remove queued message',
      'chat.followUpHint': 'Send → {mode} · Ctrl+↵ → {opposite}',
      'chat.context': 'Context window',
      'chat.percent': '{used}% used ({remaining}% remaining)',
      'chat.tokens': '{used} tokens used out of {max}',
      'chat.unavailable': 'Context usage unavailable',
      'chat.unknown': 'unknown',
      'chat.compactions': 'Auto-compactions: {count}',
      'settings.diagnoseMode': 'Investigation mode',
      'settings.diagnoseAskFirst': 'Ask early (save tokens, recommended)',
      'settings.diagnoseThorough': 'Thorough (try to finish autonomously)',
      'settings.diagnoseModeHint': '"Ask early" stops within ~15 steps as soon as info is missing or ambiguous; "Thorough" allows deeper cross-file checks before asking.',
      'settings.subagentProvider': 'Execution engine',
      'settings.subagentProviderCodex': 'Codex CLI subagent (codex)',
      'settings.subagentProviderHint': 'Uses your local Codex CLI login and quota.',
      'settings.parallel': 'Parallel fixes',
      'settings.parallelHint': 'Maximum concurrent defect fixes across all projects; 1 fixes them one by one (max 8)',
      'settings.skill': 'Bug-fix skill',
      'settings.skillHint': 'Discovered from .agents/skills and .codex/skills in this repository',
      'settings.skillNone': 'No skill',
      'settings.invalidBranch': 'Choose a base branch',
      'settings.invalidParallel': 'Parallel fixes must be an integer between 1 and 8',
      'setup.title': 'Complete the settings first',
      'setup.detail': 'Choose a local base branch for this project. Both manual and automatic applies use this branch.',
      'integration.title': 'Local bug-fix branch',
      'integration.branchMissing': 'Branch missing',
      'integration.baseLabel': 'Based on',
      'integration.applied': '{count} fixes applied',
      'integration.merge': 'Merge bug-fix branch into base branch',
      'integration.merging': 'Merging…',
      'integration.mergeHint': 'Merges the whole bug-fix branch into the base branch with git merge --no-ff (local only, nothing pushed); conflicts can be continued or aborted.',
      'integration.mergedAt': 'Merged into {branch}',
      'integration.mergeDone': 'Merged the bug-fix branch into the base branch (local commit, not pushed)',
      'integration.reset': 'Abandon bug-fix branch',
      'integration.resetConfirm': 'Confirm abandon',
      'integration.resetCancel': 'Cancel',
      'integration.resetHint': 'Deletes the local bug-fix branch and its worktree. Commits already applied to it are lost (defects return to Fixed so they can be applied again).',
      'integration.resetDone': 'Abandoned the bug-fix branch',
      'integration.none': 'Review completed fixes and apply them individually or together to the local base branch. Nothing is pushed.',
      'integration.mergeConflictTitle': 'Bug-fix branch merge conflict: manual resolution needed',
      'integration.mergeConflictDetail': 'Merging the bug-fix branch into base branch {branch} produced conflicts. Resolve the files in the directory below, then click "Continue merge"; or abort this merge.',
      'action.applyAll': 'Apply all to base branch ({count})',
      'progress.applyAll': 'Applying all fixes to the base branch…',
      'progress.apply': 'Applying the fix to the base branch…',
      'progress.markFixed': 'Marking the defect as fixed…',
      'notice.appliedAll': 'Applied all pending fixes to the local base branch',
      'action.startAll': 'Fix all',
      'action.stop': 'Stop',
      'action.stopping': 'Stopping…',
      'action.fix': 'Fix',
      'action.retry': 'Fix again',
      'action.retryConfirm': 'Confirm re-fix',
      'action.retryCancel': 'Cancel',
      'action.retryHintChanges': 'Confirming removes this worktree and unmerged edits, clears the conversation and chat uploads, and starts a new session. Defect attachments are kept.',
      'action.merge': 'Apply to base branch',
      'action.mergeHint': 'Commit worktree edits, skip build outputs, and cherry-pick onto the local base branch. Nothing is pushed.',
      'action.discard': 'Discard fix',
      'action.markFixed': 'Mark fixed',
      'action.delete': 'Delete',
      'action.confirmDelete': 'Confirm delete',
      'action.cancelDelete': 'Cancel',
      'action.confirmDiscard': 'Confirm discard',
      'action.cancelDiscard': 'Cancel',
      'action.withdraw': 'Withdraw',
      'action.withdrawConfirm': 'Confirm withdraw',
      'action.withdrawCancel': 'Cancel',
      'action.withdrawHint': 'Withdraw this fix from the local review branch, clear its conversation and chat uploads, and start a new session.',
      'action.clear': 'Clear list',
      'action.clearConfirm': 'Confirm clear',
      'action.clearCancel': 'Cancel',
      'action.detail': 'Show details',
      'action.hideDetail': 'Hide details',
      'action.appendDesc': 'Add details',
      'action.appendDescSave': 'Append',
      'action.editDesc': 'Edit details',
      'action.editDescSave': 'Save',
      'action.expand': 'Expand',
      'action.collapse': 'Collapse',
      'action.liveView': 'Live progress',
      'action.hideLiveView': 'Hide progress',
      'action.continue': 'Continue fixing',
      'action.continueHint': 'Paste screenshots directly in the box with Ctrl+V',
      'status.idle': 'Pending',
      'status.preparing': 'Preparing',
      'status.running': 'Fixing',
      'status.question': 'Needs input',
      'status.done': 'Fixed',
      'status.applied': 'Applied to bug-fix branch',
      'status.merged': 'Committed locally',
      'status.resolved': 'Marked fixed',
      'status.conflict': 'Merge conflict',
      'status.pending': 'To apply',
      'status.failed': 'Failed',
      'status.stopped': 'Stopped',
      'status.discarded': 'Discarded',
      'counts.done': '{count} fixed',
      'counts.applied': '{count} on branch',
      'counts.question': '{count} need input',
      'counts.failed': '{count} failed',
      'counts.idle': '{count} pending',
      'counts.merged': '{count} merged',
      'counts.resolved': '{count} marked fixed',
      'counts.pending': '{count} to apply',
      'counts.conflict': '{count} conflicts',
      'counts.running': '{count} running',
      'counts.stopped': '{count} stopped',
      'batch.running': 'Fixing automatically: {done}/{total} handled (parallel {parallel})',
      'batch.hint': 'Each defect runs in its own local Git worktree, so failures or questions never block the others.',
      'batch.finished': 'Batch finished: fixed {done}, on bug-fix branch {applied}, merged {merged}, needs input {question}, failed {failed}, to apply {pending}, stopped {stopped}',
      'batch.none': 'No defects can be fixed automatically; batch fixing only handles Pending defects',
      'batch.scopeAll': 'Fix all pending ({count})',
      'batch.scopeFiltered': 'Fix filtered pending ({count})',
      'batch.startHint': 'Start fixing pending defects per current settings; each runs in its own Git worktree',
      'search.placeholder': 'Search defect id / title',
      'filter.status': 'Status',
      'filter.all': 'All',
      'filter.pending': 'Pending',
      'filter.running': 'Running',
      'filter.question': 'Needs input',
      'filter.done': 'Fixed',
      'filter.applied': 'On bug-fix branch',
      'filter.failed': 'Failed',
      'filter.merged': 'Merged',
      'filter.resolved': 'Marked fixed',
      'filter.pendingApply': 'To apply',
      'filter.conflict': 'Merge conflict',
      'filter.stopped': 'Stopped',
      'empty.loading': 'Reading repository…',
      'empty.notGitTitle': 'This directory is not a Git repository',
      'empty.notGitDetail': 'Automatic defect fixing needs the Session working directory to be inside a Git repository. Switch to a Session in that repository and open this tab again.',
      'empty.noBugs': 'No defects yet',
      'empty.noBugsDetail': 'Click "Import Excel / CSV" or "Add text issue" at the top right to load defects.',
      'empty.noMatch': 'No defects match the current filters.',
      'empty.errorTitle': 'Read failed',
      'empty.cwd': 'Current directory',
      'empty.cwdUnknown': 'The Session working directory is unavailable. Open the Session and refresh the page.',
      'bug.noId': 'No id',
      'bug.severity': 'Severity',
      'bug.state': 'State',
      'bug.creator': 'Reporter',
      'bug.registeredAt': 'Logged',
      'bug.requirement': 'Requirement',
      'bug.plan': 'Test plan',
      'bug.files': 'Changed files',
      'bug.cause': 'Cause',
      'bug.change': 'Change',
      'bug.filesTruncated': 'Showing the first {shown} of {count}',
      'bug.verificationPass': 'Build passed',
      'bug.verificationFail': 'Build failed',
      'bug.verificationNone': 'Not verified',
      'bug.summary': 'Summary',
      'bug.waiting': 'Pending',
      'status.queued': 'Queued',
      'bug.processing': 'Processing',
      'bug.baseBranch': 'Base branch',
      'bug.attempt': 'Attempt {count}',
      'bug.elapsed': 'Elapsed {time}',
      'bug.filesCount': '{count} files',
      'bug.diffHint': 'Click a file to compare it in the right sidebar',
      'bug.guidanceTitle': 'Your instructions',
      'bug.questionTitle': 'The AI needs your input',
      'bug.guidancePlaceholder': 'Write your instruction; the AI continues in the same worktree…',
      'bug.guidanceEmpty': 'Write your instruction first',
      'bug.appendDescPlaceholder': 'Add reproduction steps, logs, or extra requirements to append to this defect…',
      'bug.appendDescEmpty': 'Enter details to append first',
      'notice.descAppended': 'Appended details to defect {id}',
      'notice.edited': 'Updated details for defect {id}',
      'bug.editTitleLabel': 'Title *',
      'bug.editAnalysisLabel': 'Details (supports Ctrl+V image paste)',
      'bug.editTitleEmpty': 'Title cannot be empty',
      'bug.imagesLabel': 'Defect screenshots ({count}/4, kept when discarding a fix)',
      'bug.pasteImageHint': 'Paste screenshots with Ctrl+V (max 4, ≤4MB each)',
      'bug.autoApplyOff': 'Automatic apply is off. Review the changes and select “Apply to base branch”.',
      'bug.liveTitle': 'Read-only progress (live worktree changes)',
      'bug.liveNoChanges': 'AI is analyzing the codebase; no file changes yet…',
      'bug.livePhasePreparing': 'Preparing isolated worktree and prompt…',
      'bug.livePhaseRunning': 'AI is investigating and editing…',
      'bug.liveSteerPlaceholder': 'Need to add details or steer mid-run? Write here and click "Send & continue" to keep existing changes in the same worktree…',
      'action.steer': 'Send & continue',
      'merge.title': 'Bug-fix branch conflict: manual resolution needed',
      'merge.detail': 'Applying defect {id} onto the local bug-fix branch {branch} produced conflicts. Resolve the files in the directory below, then click "Continue merge"; or abort this apply.',
      'merge.dir': 'Resolve in',
      'merge.files': 'Conflicted files',
      'merge.filesCount': 'Conflicted files ({count}, click to inspect)',
      'merge.showAllFiles': 'Show all {count}',
      'merge.hideExtraFiles': 'Collapse list',
      'merge.showMessage': 'Show Git details',
      'merge.hideMessage': 'Hide details',
      'merge.aiResolve': 'Resolve with AI',
      'merge.aiResolving': 'AI resolving…',
      'merge.aiGuidancePlaceholder': 'Optional: guidance for AI conflict resolution (e.g. keep both / prefer X)',
      'merge.continue': 'Continue merge',
      'merge.abort': 'Abort merge',
      'notice.imported': 'Imported {name}',
      'notice.importedCounts': 'added {added}, updated {updated}, removed {removed} (existing fixes keep their state)',
      'notice.textImported': 'Added issue {id}',
      'import.mode': 'Import mode',
      'import.replace': 'Replace list',
      'import.append': 'Append to list',
      'textImport.title': 'Add issue from text',
      'textImport.summaryLabel': 'Summary (optional)',
      'textImport.summaryPlaceholder': 'Leave empty to use the first line of the description',
      'textImport.contentLabel': 'Problem description *',
      'textImport.contentPlaceholder': 'Paste error logs, symptoms, or fix requirements…',
      'textImport.empty': 'Enter a summary or description first',
      'textImport.submit': 'Add to list',
      'textImport.cancel': 'Cancel',
      'notice.batchStarted': 'Started automatic fixing',
      'notice.stopped': 'Requested stop for all fixes',
      'notice.merged': 'Applied defect {id} to local base branch {branch}. Nothing was pushed.',
      'notice.integrated': 'Merged the bug-fix branch into the base branch (local commit, not pushed)',
      'notice.continued': 'Merge continued',
      'notice.aborted': 'Merge aborted; you can apply again',
      'notice.started': 'Started fixing',
      'notice.workerOutdated': 'This action requires a newer project service. Wait for active tasks to finish, then reopen the project and try again.',
      'notice.resetFailed': 'The project service did not return a new conversation. Reopen the project and check the defect.',
      'notice.discarded': 'Discarded the fix for defect {id} and cleared its conversation',
      'notice.markedFixed': 'Marked {id} as fixed',
      'notice.deleted': 'Deleted {id}',
      'notice.stoppedOne': 'Requested stop for {id}',
      'notice.withdrawn': 'Withdrew defect {id} from the bug-fix branch',
      'notice.cleared': 'Cleared defect list',
      'cleanup.title': 'Some temporary worktrees or branches could not be removed',
      'cleanup.hint': 'These directories or branches may be locked by another process. Open the folder to inspect, then retry cleanup:',
      'cleanup.open': 'Open folder',
      'cleanup.retry': 'Retry cleanup',
      'cleanup.dismiss': 'Dismiss',
      'notice.cleanupRetried': 'Cleanup retried',
      'notice.cleanupDismissed': 'Cleanup warning dismissed',
      'notice.retried': 'Restarted the fix',
      'notice.continuedFix': 'Continued the fix with your instruction',
      'notice.settingsSaved': 'Settings saved',
      'notice.rescanned': 'Repository rescanned',
      'notice.briefRefreshed': 'Regenerated AI project context for this round',
      'error.title': 'Action failed',
      'error.dismiss': 'Dismiss',
      'error.staleTitle': 'The view may be out of date',
      'error.staleAction': 'Reload',
      'hint.dirtyMerge': 'Applying a fix requires a clean worktree for the branch that holds it. Commit or stash your changes first.',
      'diff.title': 'Defect change',
      'diff.loading': 'Loading comparison…',
      'diff.error': 'Failed to load comparison: {message}',
      'diff.missing': 'This file has no displayable diff.',
      'diff.binary': 'Binary file; text comparison is unavailable.',
      'diff.noParams': 'Tab parameters are missing. Reopen the file from the defect list.',
      'diff.context': 'Defect {id}',
      'diff.conflictContext': 'Merge conflict preview',
      'diff.truncated': 'Large file; showing first 256KB',
      'diff.added': '+{count}',
      'diff.deleted': '−{count}',
    }

    /**
     * Render a locale string, substituting `{name}` placeholders when given.
     * @param {(key: string) => string} t - bound translator.
     * @param {string} key - dictionary key.
     * @param {Record<string, unknown>} [values] - placeholder values.
     * @returns {string} rendered text.
     */
    function text(t, key, values) {
      let value = t(key)
      if (values === undefined) return value
      for (const name of Object.keys(values)) value = value.split(`{${name}}`).join(String(values[name]))
      return value
    }

    /**
     * Serialize query parameters.
     * @param {Record<string, string>} values - query values.
     * @returns {string} encoded query without the leading `?`.
     */
    function queryString(values) {
      const params = new URLSearchParams()
      for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== '') params.set(key, value)
      return params.toString()
    }

    /**
     * Format a duration in milliseconds for short status lines.
     * @param {number} ms - elapsed milliseconds.
     * @returns {string} `12s`, `3m 4s`, or `1h 2m`.
     */
    function duration(ms) {
      const seconds = Math.max(0, Math.floor(ms / 1000))
      if (seconds < 60) return `${seconds}s`
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) return `${minutes}m ${seconds % 60}s`
      return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
    }

    /**
     * Read remembered navigation parameters for one restored tab.
     * @param {string} contentId - persisted tab content id.
     * @returns {Record<string, string> | undefined} remembered parameters.
     */
    function recallTabParams(contentId) {
      if (contentId === '' || typeof localStorage === 'undefined') return undefined
      try {
        const raw = localStorage.getItem(TAB_PARAMS_KEY)
        if (raw === null) return undefined
        const parsed = JSON.parse(raw)
        return typeof parsed === 'object' && parsed !== null ? parsed[contentId] : undefined
      } catch {
        return undefined
      }
    }

    /**
     * Remember navigation parameters for one tab id.
     * @param {string} contentId - persisted tab content id.
     * @param {Record<string, string>} params - navigation parameters.
     */
    function rememberTabParams(contentId, params) {
      if (contentId === '' || typeof localStorage === 'undefined') return
      try {
        const raw = localStorage.getItem(TAB_PARAMS_KEY)
        const parsed = raw === null ? {} : JSON.parse(raw)
        const map = typeof parsed === 'object' && parsed !== null ? parsed : {}
        map[contentId] = params
        const keys = Object.keys(map)
        while (keys.length > TAB_PARAMS_LIMIT) {
          const oldest = keys.shift()
          if (oldest !== undefined) delete map[oldest]
        }
        localStorage.setItem(TAB_PARAMS_KEY, JSON.stringify(map))
      } catch {
        // storage unavailable: the tab still works until the page reloads
      }
    }

    /**
     * Read one right-sidebar tab's parameters, falling back to the remembered copy.
     * @param {object} tab - tab record from `useTabInfo()`.
     * @returns {Record<string, string>} navigation parameters.
     */
    function tabParams(tab) {
      const params = tab?.navigation?.params
      if (params !== null && typeof params === 'object' && Object.keys(params).length > 0) return params
      const contentId = typeof tab?.contentId === 'string' ? tab.contentId : ''
      return recallTabParams(contentId) ?? {}
    }

    /**
     * POST one JSON action and return its payload.
     * @param {string} sessionId - current Session id.
     * @param {string} cwd - Session working directory.
     * @param {string} path - route path.
     * @param {object} payload - extra JSON fields.
     * @returns {Promise<object>} the Host payload.
     */
    let outdatedWorker = false
    const resetActions = new Set([API.discard, API.retry, API.withdraw])
    const needsCurrentWorker = new Set([...resetActions, API.merge, API.markFixed, API.applyAll, API.fix, API.batch, API.continue, API.threadSettings, API.codexDefaults, API.interrupt])
    let activeProjectId = ''
    let defaultProjectId = ''
    function withProject(url) {
      if (!activeProjectId || web || typeof url !== 'string' || !url.startsWith('api/git-bugfix/')) return url
      const sep = url.includes('?') ? '&' : '?'
      return `${url}${sep}project=${encodeURIComponent(activeProjectId)}`
    }

    async function localFetch(path, options) {
      try { return await fetch(withProject(path), options) }
      catch (error) {
        if (error.name === 'AbortError') throw error
        throw Error(web ? '无法连接网页版，请重新运行「启动网页版.cmd」。已保存的消息可在重新打开项目后查看。'
          : '无法连接项目服务，请重新打开工作台。已保存的消息会保留。')
      }
    }

    async function postJson(sessionId, cwd, path, payload) {
      if (outdatedWorker && (needsCurrentWorker.has(path) || (path === API.message && ['start', 'continue'].includes(payload.mode)))) {
        throw new Error(t('notice.workerOutdated'))
      }
      const response = await localFetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, cwd, ...payload }),
      })
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }
      if (!response.ok || data === null || data.ok !== true) {
        throw new Error((data !== null && typeof data.error === 'string' ? data.error : '') || `请求失败（HTTP ${response.status}）`)
      }
      if (resetActions.has(path)) {
        const nextId = data.state?.bugs?.find(bug => bug.key === payload.key)?.conversationId
        if (!nextId || nextId === payload.conversationId) throw new Error(t('notice.resetFailed'))
      }
      return data
    }

    const backgroundActions = new Set([API.fix, API.retry, API.continue, API.batch, API.stop, API.message])
    const applyProgressLabels = {
      [API.merge]: 'progress.apply',
      [API.applyAll]: 'progress.applyAll',
      [API.markFixed]: 'progress.markFixed',
    }

    function hasActiveWork(data) {
      return data?.batch?.running === true
        || data?.batch?.activeKeys?.length > 0
        || (data?.counts?.preparing ?? 0) + (data?.counts?.running ?? 0) > 0
        || data?.merge?.aiResolving === true
    }

    /**
     * Build the fetcher/action state shared by the view and its blocks.
     * @param {string | undefined} sessionId - current Session id.
     * @param {string | undefined} cwd - Session working directory.
     * @param {(key: string) => string} t - bound translator.
     * @returns {object} snapshot state and actions.
     */
    function useBugfix(sessionId, cwd, t) {
      const [snap, setSnap] = useState({ status: 'loading', data: null, error: '' })
      const [version, setVersion] = useState(0)
      const [pollUntil, setPollUntil] = useState(0)
      const [busy, setBusy] = useState(false)
      const [applyProgress, setApplyProgress] = useState('')
      const [noticeState, setNoticeState] = useState({ text: '', seq: 0 })
      const notice = noticeState.text
      const setNotice = useCallback(value => {
        const next = typeof value === 'string' ? value : ''
        setNoticeState(previous => ({ text: next, seq: previous.seq + 1 }))
      }, [])
      const [actionError, setActionError] = useState('')
      const alive = useRef(true)
      const requestRef = useRef(undefined)
      const project = useMemo(() => ({ sessionId, cwd }), [sessionId, cwd])
      const currentProject = useRef(project)
      currentProject.current = project

      useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
          if (requestRef.current !== undefined) requestRef.current.abort()
        }
      }, [])

      const load = useCallback(async () => {
        if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '') return
        if (currentProject.current !== project) return
        if (requestRef.current !== undefined) requestRef.current.abort()
        const controller = new AbortController()
        requestRef.current = controller
        try {
          const response = await localFetch(`${API.state}?${queryString({ sessionId, cwd, native: nativeView ? '1' : undefined })}`, { signal: controller.signal })
          let data = null
          try {
            data = await response.json()
          } catch {
            data = null
          }
          if (!response.ok || data === null || data.ok !== true) {
            throw new Error(typeof data?.error === 'string' && data.error !== '' ? data.error : `HTTP ${response.status}`)
          }
          if (!alive.current || controller.signal.aborted || currentProject.current !== project) return
          setSnap({ status: 'ready', data: data.state, error: '' })
          setVersion(value => value + 1)
        } catch (error) {
          if (controller.signal.aborted || !alive.current || currentProject.current !== project) return
          const message = error instanceof Error ? error.message : String(error)
          setVersion(value => value + 1)
          setSnap(previous => previous.data !== null
            ? { ...previous, error: message }
            : { status: 'error', data: null, error: message })
        }
      }, [sessionId, cwd, project])

      useEffect(() => {
        setSnap({ status: 'loading', data: null, error: '' })
        setPollUntil(0)
        setBusy(false)
        setApplyProgress('')
        setNotice('')
        setActionError('')
        void load()
      }, [load])

      const active = hasActiveWork(snap.data)
      useEffect(() => {
        const idle = !active && Date.now() >= pollUntil
        if (idle && !nativeView && !snap.data?.bugs?.some(bug => bug.desktopThreadId || bug.native)) return undefined
        const timer = setTimeout(() => { void load() }, idle ? 5000 : 1200)
        return () => clearTimeout(timer)
      }, [active, pollUntil, version, load])

      useEffect(() => {
        if (noticeState.text === '') return undefined
        const timer = setTimeout(() => setNoticeState(previous => (
          previous.seq === noticeState.seq ? { text: '', seq: previous.seq } : previous
        )), 2000)
        return () => clearTimeout(timer)
      }, [noticeState.text, noticeState.seq])

      const applyState = useCallback(payload => {
        if (alive.current && currentProject.current === project && payload?.state) {
          if (requestRef.current !== undefined) {
            requestRef.current.abort()
            requestRef.current = undefined
          }
          setSnap({ status: 'ready', data: payload.state, error: '' })
          setVersion(value => value + 1)
        }
        return payload
      }, [project])

      const postAction = useCallback(async (path, payload) => {
        const response = await postJson(sessionId, cwd, path, payload ?? {})
        if (!alive.current || currentProject.current !== project) return undefined
        applyState(response)
        const awaitingState = backgroundActions.has(path) && !hasActiveWork(response.state)
        if (!response.state || awaitingState) await load()
        if (!alive.current || currentProject.current !== project) return undefined
        // An older worker can acknowledge a job before its snapshot shows it as active.
        if (awaitingState) setPollUntil(Date.now() + 6000)
        return response
      }, [sessionId, cwd, project, applyState, load])

      const call = useCallback(async (path, payload, successText) => {
        if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '') return undefined
        const progress = applyProgressLabels[path]
        if (progress) setApplyProgress(progress)
        setBusy(true)
        setNotice('')
        setActionError('')
        try {
          const response = await postAction(path, payload)
          if (!response) return undefined
          if (typeof successText === 'string' && successText !== '') setNotice(successText)
          return response
        } catch (error) {
          if (!alive.current || currentProject.current !== project) return
          setActionError(error instanceof Error ? error.message : String(error))
          // A failed apply may already have saved a task commit and a pending status.
          await load()
          return undefined
        } finally {
          if (alive.current && currentProject.current === project) {
            setBusy(false)
            if (progress) setApplyProgress('')
          }
        }
      }, [sessionId, cwd, project, postAction, load, setNotice])

      const importFile = useCallback(async (file, mode = 'replace') => {
        if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '' || file === null || file === undefined) return
        setBusy(true)
        setActionError('')
        try {
          const buffer = await file.arrayBuffer()
          const response = await fetch(withProject(`${API.import}?${queryString({ sessionId, cwd, mode, name: file.name })}`), {
            method: 'POST',
            headers: { 'content-type': 'application/octet-stream' },
            body: buffer,
          })
          let data = null
          try {
            data = await response.json()
          } catch {
            data = null
          }
          if (!response.ok || data === null || data.ok !== true) {
            throw new Error((data !== null && typeof data.error === 'string' ? data.error : '') || `导入失败（HTTP ${response.status}）`)
          }
          applyState(data)
          const counts = data.counts ?? { added: 0, updated: 0, removed: 0 }
          setNotice(`${text(t, 'notice.imported', { name: file.name })}：${text(t, 'notice.importedCounts', counts)}`)
        } catch (error) {
          setActionError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy(false)
        }
      }, [sessionId, cwd, applyState, t])

      const importSkillFile = useCallback(async (file, scope = 'global') => {
        if (typeof sessionId !== 'string' || sessionId === '' || typeof cwd !== 'string' || cwd === '' || !file) return
        setBusy(true)
        setActionError('')
        try {
          const buffer = await file.arrayBuffer()
          const targetScope = scope === 'project' ? 'project' : 'global'
          const response = await fetch(withProject(`${API.importSkillFile}?${queryString({ sessionId, cwd, scope: targetScope, name: file.name })}`), {
            method: 'POST',
            headers: { 'content-type': 'application/octet-stream' },
            body: buffer,
          })
          let data = null
          try {
            data = await response.json()
          } catch {
            data = null
          }
          if (!response.ok || data === null || data.ok !== true) {
            throw new Error((data !== null && typeof data.error === 'string' ? data.error : '') || `导入技能失败（HTTP ${response.status}）`)
          }
          applyState(data)
          const names = Array.isArray(data.imported) ? data.imported.map(item => item.name).filter(Boolean) : []
          const destText = targetScope === 'project' ? '当前项目 .codex/skills' : '全局 .codex/skills'
          setNotice(names.length > 0 ? `已导入技能「${names.join('、')}」到${destText}` : `已导入技能到${destText}`)
        } catch (error) {
          setActionError(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy(false)
        }
      }, [sessionId, cwd, applyState])

      return { snap, busy, applyProgress, notice, actionError, call, postAction, importFile, importSkillFile, load, setActionError, setNotice }
    }

    /**
     * Re-render once per second while a fix is active so elapsed time advances.
     * @param {boolean} active - whether the ticker should run.
     * @returns {number} current epoch time.
     */
    function useTick(active) {
      const [now, setNow] = useState(() => Date.now())
      useEffect(() => {
        if (!active) return undefined
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [active])
      return now
    }

    /** Status metadata: dictionary key and CSS tone. */
    const STATUS_META = {
      queued: { key: 'status.queued', tone: 'idle', glyph: '◷' },
      idle: { key: 'status.idle', tone: 'idle', glyph: '○' },
      preparing: { key: 'status.preparing', tone: 'running', glyph: '◌' },
      running: { key: 'status.running', tone: 'running', glyph: '◌' },
      question: { key: 'status.question', tone: 'question', glyph: '?' },
      done: { key: 'status.done', tone: 'done', glyph: '✓' },
      applied: { key: 'status.applied', tone: 'applied', glyph: '✓' },
      merged: { key: 'status.merged', tone: 'merged', glyph: '✓✓' },
      resolved: { key: 'status.resolved', tone: 'merged', glyph: '✓' },
      conflict: { key: 'status.conflict', tone: 'conflict', glyph: '⚠' },
      pending: { key: 'status.pending', tone: 'pending', glyph: '⏳' },
      failed: { key: 'status.failed', tone: 'failed', glyph: '✕' },
      stopped: { key: 'status.stopped', tone: 'idle', glyph: '■' },
      discarded: { key: 'status.discarded', tone: 'idle', glyph: '—' },
    }

    /** Statuses whose actions need the setup gate. */
    const STARTABLE = new Set(['idle', 'discarded'])

    /**
     * One fix-status badge.
     * @param {{ status: string, t: Function }} props - status and translator.
     * @returns {object} element.
     */
    function StatusBadge({ status, t }) {
      const meta = STATUS_META[status] ?? STATUS_META.idle
      const running = meta.tone === 'running'
      return h('span', { className: `bf-badge bf-badge--${meta.tone}` },
        running
          ? h('span', { className: 'bf-spinner', 'aria-hidden': true })
          : h('span', { className: 'bf-badge-glyph', 'aria-hidden': true }, meta.glyph),
        h('span', null, t(meta.key)),
      )
    }

    /**
     * One small tag.
     * @param {{ children?: any, tone?: string, title?: string }} props - tag content.
     * @returns {object} element.
     */
    function Tag({ children, tone, title }) {
      return h('span', { className: `bf-tag${tone === undefined ? '' : ` bf-tag--${tone}`}`, title }, children)
    }

    /**
     * One toolbar/action button.
     * @param {object} props - button properties.
     * @returns {object} element.
     */
    function Button({ children, onClick, variant, disabled, title, busy, ariaLabel }) {
      const className = `bf-btn${variant === undefined ? '' : ` bf-btn--${variant}`}${disabled ? ' bf-btn--disabled' : ''}`
      return h('button', {
        type: 'button',
        className,
        onClick: disabled ? undefined : onClick,
        disabled: disabled === true,
        title,
        'aria-label': ariaLabel,
        'aria-busy': busy === true ? 'true' : undefined,
      }, children)
    }

    /**
     * The merge-conflict banner with compact file list, AI resolve, and continue/abort controls.
     * @param {{ merge: object, bug: object | undefined, t: Function, busy: boolean, resolvingAi: boolean, onOpenConflictFile: Function, onAiResolve: Function, onContinue: Function, onAbort: Function }} props - banner facts.
     * @returns {object} element.
     */
    function MergeBanner({ merge, bug, t, busy, resolvingAi, onOpenConflictFile, onAiResolve, onContinue, onAbort }) {
      const [showAllFiles, setShowAllFiles] = useState(false)
      const [showMessage, setShowMessage] = useState(false)
      const [guidance, setGuidance] = useState('')
      const integrationMerge = merge.kind === 'integration-merge'
      const id = bug !== undefined && bug.id !== '' ? `#${bug.id}` : merge.key
      const files = Array.isArray(merge.files) ? merge.files : []
      const previewLimit = 6
      const visibleFiles = showAllFiles ? files : files.slice(0, previewLimit)
      return h('div', { className: 'bf-banner bf-banner--warn', role: 'alert' },
        h('div', { className: 'bf-row bf-row--between' },
          h('div', { className: 'bf-banner-title' }, t(integrationMerge ? 'integration.mergeConflictTitle' : 'merge.title')),
          merge.message !== '' && h('button', {
            type: 'button',
            className: 'bf-detail-toggle',
            onClick: () => setShowMessage(value => !value),
          }, t(showMessage ? 'merge.hideMessage' : 'merge.showMessage')),
        ),
        h('div', { className: 'bf-banner-text' }, integrationMerge
          ? text(t, 'integration.mergeConflictDetail', { branch: merge.branch })
          : text(t, 'merge.detail', { id, branch: merge.branch })),
        h('div', { className: 'bf-banner-line' },
          h('span', { className: 'bf-muted' }, `${t('merge.dir')}：`),
          h('code', { className: 'bf-code bf-break' }, merge.dir),
        ),
        files.length > 0 && h('div', { className: 'bf-banner-files-wrap' },
          h('div', { className: 'bf-row bf-row--tight' },
            h('span', { className: 'bf-muted' }, text(t, 'merge.filesCount', { count: files.length })),
            files.length > previewLimit && h('button', {
              type: 'button',
              className: 'bf-detail-toggle',
              onClick: () => setShowAllFiles(value => !value),
            }, showAllFiles ? t('merge.hideExtraFiles') : text(t, 'merge.showAllFiles', { count: files.length })),
          ),
          h('div', { className: `bf-banner-files${showAllFiles ? ' bf-banner-files--scroll' : ''}` },
            visibleFiles.map(file => h('button', {
              key: file,
              type: 'button',
              className: 'bf-file-chip',
              title: file,
              onClick: () => onOpenConflictFile(file),
            }, file)),
          ),
        ),
        showMessage && merge.message !== '' && h('pre', { className: 'bf-banner-pre' }, merge.message),
        !nativeView && h('textarea', {
          className: 'bf-textarea',
          rows: 2,
          placeholder: t('merge.aiGuidancePlaceholder'),
          value: guidance,
          disabled: busy || resolvingAi,
          onChange: event => setGuidance(event.target.value),
        }),
        h('div', { className: 'bf-row' },
          !nativeView && h('button', { type: 'button', className: 'bf-btn bf-btn--primary', disabled: busy || resolvingAi, onClick: () => onAiResolve(guidance) },
            resolvingAi ? t('merge.aiResolving') : t('merge.aiResolve')),
          h('button', { type: 'button', className: 'bf-btn', disabled: busy || resolvingAi, onClick: onContinue }, t('merge.continue')),
          h('button', { type: 'button', className: 'bf-btn bf-btn--danger', disabled: busy || resolvingAi, onClick: onAbort }, t('merge.abort')),
        ),
      )
    }

    /**
     * Render the settings form from a local draft.
     * @param {object} props - form facts.
     * @returns {object} element.
     */
    function navIcon(kind, filled = false) {
      if (kind === 'sidebar') {
        return h('svg', { width: 18, height: 18, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          filled && h('rect', { x: 2.5, y: 3.5, width: 5, height: 13, rx: 1.5, fill: 'currentColor', opacity: 0.25, stroke: 'none' }),
          h('rect', { x: 2.5, y: 3.5, width: 15, height: 13, rx: 2.5 }),
          h('path', { d: 'M7.5 3.5v13' }),
        )
      }
      if (kind === 'bugfix') {
        return h('svg', { width: 17, height: 17, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('path', { d: 'M7 6.5V5a3 3 0 0 1 6 0v1.5' }),
          h('rect', { x: 5.5, y: 6.5, width: 9, height: 9.5, rx: 4.5 }),
          h('path', { d: 'M5.5 9.5H3M17 9.5h-2.5M5.5 13H3.5M16.5 13h-2M10 6.5V16' }),
        )
      }
      if (kind === 'skills') {
        return h('svg', { width: 17, height: 17, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('rect', { x: 3, y: 3, width: 5.5, height: 5.5, rx: 1.2 }),
          h('rect', { x: 11.5, y: 3, width: 5.5, height: 5.5, rx: 1.2 }),
          h('rect', { x: 3, y: 11.5, width: 5.5, height: 5.5, rx: 1.2 }),
          h('path', { d: 'M14.25 11.5v5.5M11.5 14.25h5.5' }),
        )
      }
      if (kind === 'settings') {
        return h('svg', { width: 17, height: 17, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('circle', { cx: 10, cy: 10, r: 2.6 }),
          h('path', { d: 'M10 2.75v2M10 15.25v2M4.87 4.87l1.42 1.42M13.71 13.71l1.42 1.42M2.75 10h2M15.25 10h2M4.87 15.13l1.42-1.42M13.71 6.29l1.42-1.42' }),
        )
      }
      if (kind === 'skill-cube') {
        return h('svg', { width: 17, height: 17, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('path', { d: 'M10 3L16 6.4v7.2L10 17l-6-3.4V6.4L10 3z' }),
          h('path', { d: 'M4 6.4L10 9.8l6-3.4M10 9.8V17' }),
        )
      }
      if (kind === 'search') {
        return h('svg', { width: 15, height: 15, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('circle', { cx: 9, cy: 9, r: 5.5 }),
          h('path', { d: 'M13.5 13.5L17 17' }),
        )
      }
      if (kind === 'folder') {
        return h('svg', { width: 16, height: 16, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('path', { d: 'M2.75 6A1.75 1.75 0 0 1 4.5 4.25h3.7l1.55 1.85H15.5A1.75 1.75 0 0 1 17.25 7.85v6.4A1.75 1.75 0 0 1 15.5 16h-11a1.75 1.75 0 0 1-1.75-1.75V6z' }),
        )
      }
      if (kind === 'folder-add') {
        return h('svg', { width: 16, height: 16, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('path', { d: 'M2.75 6A1.75 1.75 0 0 1 4.5 4.25h3.7l1.55 1.85H15.5A1.75 1.75 0 0 1 17.25 7.85v2.4' }),
          h('path', { d: 'M10.5 16h-6a1.75 1.75 0 0 1-1.75-1.75V6' }),
          h('path', { d: 'M14.75 11.75v5M12.25 14.25h5' }),
        )
      }
      if (kind === 'close-sm') {
        return h('svg', { width: 13, height: 13, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true },
          h('path', { d: 'M6 6l8 8M14 6l-8 8' }),
        )
      }
      if (kind === 'chevron-down') {
        return h('svg', { width: 14, height: 14, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('path', { d: 'M5.5 7.75L10 12.25l4.5-4.5' }),
        )
      }
      return null
    }

    function Switch({ checked, disabled, onChange, ariaLabel, id }) {
      return h('button', {
        id,
        type: 'button',
        role: 'switch',
        className: `bf-switch${checked ? ' bf-switch--on' : ''}`,
        'aria-checked': checked ? 'true' : 'false',
        'aria-label': ariaLabel,
        disabled: disabled === true,
        onClick: () => { if (!disabled) onChange(!checked) },
      }, h('span', { className: 'bf-switch-thumb', 'aria-hidden': true }))
    }

    function Sidebar({ activeTab, onSelectTab, collapsed, onToggleCollapse, bugCount, skillCount, settingsIncomplete, projects, activeProjectCwd, onSelectProject, onAddProject, onRemoveProject, addingProject }) {
      const toggleLabel = collapsed ? '展开侧边栏' : '收起侧边栏'
      const items = [
        { id: 'bugfix', label: '缺陷修复', count: bugCount },
        { id: 'skills', label: '技能', count: skillCount },
        { id: 'settings', label: '设置', dot: settingsIncomplete },
      ]
      const projectList = Array.isArray(projects) ? projects : []
      return h('aside', { className: collapsed ? 'bf-sidebar bf-sidebar--collapsed' : 'bf-sidebar', 'aria-label': '主导航' },
        h('div', { className: 'bf-sidebar-top' },
          !collapsed && h('div', { className: 'bf-sidebar-brand' },
            h('img', { src: 'icon.svg', width: 22, height: 22, alt: '' }),
            h('span', null, '缺陷修复台'),
          ),
          h('button', {
            type: 'button',
            className: 'bf-sidebar-toggle',
            onClick: onToggleCollapse,
            'aria-label': toggleLabel,
            'aria-expanded': !collapsed,
            title: toggleLabel,
          }, navIcon('sidebar', !collapsed)),
        ),
        h('nav', { className: 'bf-sidebar-nav', role: 'tablist', 'aria-orientation': 'vertical' },
          items.map(item => h('button', {
            key: item.id,
            type: 'button',
            role: 'tab',
            'aria-label': collapsed ? item.label : undefined,
            title: collapsed ? item.label : undefined,
            'aria-selected': activeTab === item.id ? 'true' : 'false',
            className: `bf-nav-item${activeTab === item.id ? ' bf-nav-item--active' : ''}`,
            onClick: () => onSelectTab(item.id),
          },
          h('span', { className: 'bf-nav-icon' }, navIcon(item.id)),
          !collapsed && h('span', { className: 'bf-nav-label' }, item.label),
          item.dot && h('span', { className: 'bf-nav-dot', title: '需要完成设置' }),
          !collapsed && !item.dot && item.count > 0 && h('span', { className: 'bf-nav-count' }, item.count),
          )),
        ),
        h('div', { className: 'bf-sidebar-projects', 'aria-label': '项目' },
          h('div', { className: 'bf-projects-head' },
            !collapsed && h('span', { className: 'bf-projects-title' }, '项目'),
            h('button', {
              type: 'button',
              className: 'bf-projects-add',
              onClick: onAddProject,
              disabled: addingProject === true,
              'aria-label': '添加项目',
              title: '添加项目（选择本地 Git 文件夹）',
            }, navIcon('folder-add')),
          ),
          h('div', { className: 'bf-projects-list', role: 'list' },
            projectList.map(proj => {
              const isCurrent = Boolean(activeProjectCwd && proj.cwd && (
                proj.cwd === activeProjectCwd || proj.cwd.toLowerCase() === activeProjectCwd.toLowerCase()
              ))
              const missing = proj.exists === false
              const label = proj.name || proj.cwd.split(/[\\/]/).pop() || proj.cwd
              return h('div', {
                key: proj.id || proj.cwd,
                className: `bf-project-row${isCurrent ? ' bf-project-row--active' : ''}${missing ? ' bf-project-row--missing' : ''}`,
                role: 'listitem',
              },
              h('button', {
                type: 'button',
                className: `bf-project-item${isCurrent ? ' bf-project-item--active' : ''}${missing ? ' bf-project-item--missing' : ''}`,
                title: collapsed ? label : proj.cwd,
                'aria-label': collapsed ? label : undefined,
                disabled: missing,
                'aria-current': isCurrent && !missing ? 'true' : undefined,
                onClick: () => { if (!missing) onSelectProject(proj) },
              },
              h('span', { className: 'bf-project-icon' }, navIcon('folder')),
              !collapsed && h('span', { className: 'bf-project-name' }, label),
              !collapsed && !missing && proj.activeCount > 0 && h('span', { className: 'bf-project-badge', title: `${proj.activeCount} 个任务进行中` }, proj.activeCount),
              ),
              !collapsed && (projectList.length > 1 || missing) && onRemoveProject && h('button', {
                type: 'button',
                className: 'bf-project-remove',
                'aria-label': `移除项目 ${label}`,
                title: '从列表移除',
                onClick: event => { event.stopPropagation(); onRemoveProject(proj) },
              }, navIcon('close-sm')),
              )
            }),
          ),
        ),
      )
    }

    function SkillsPanel({ state, busy, onSaveSkills, onRescan, projects, activeProjectCwd, onSelectProject, onImportSkillFolder, onImportSkillFile, importingSkill }) {
      const [query, setQuery] = useState('')
      const [scopeFilter, setScopeFilter] = useState(() => {
        try {
          const saved = sessionStorage.getItem('git-bugfix:skills-scope:v1')
          if (saved) sessionStorage.removeItem('git-bugfix:skills-scope:v1')
          if (saved === 'all' || saved === 'project' || saved === 'personal') return saved
        } catch {}
        return 'all'
      })
      const [importMenuOpen, setImportMenuOpen] = useState(false)
      const importMenuRef = useRef(null)
      const skillFileInputRef = useRef(null)
      useEffect(() => {
        if (!importMenuOpen) return undefined
        const onPointerDown = event => {
          if (importMenuRef.current && !importMenuRef.current.contains(event.target)) setImportMenuOpen(false)
        }
        const onKeyDown = event => {
          if (event.key === 'Escape') setImportMenuOpen(false)
        }
        document.addEventListener('mousedown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('mousedown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [importMenuOpen])
      const skills = state?.skills ?? []
      const settings = state?.settings ?? {}
      const useAllSkills = settings.useAllSkills === true
      const selectedSet = useMemo(() => new Set(settings.skillPaths ?? []), [settings.skillPaths])
      const availableProjects = useMemo(() => {
        const list = Array.isArray(projects) ? projects.filter(p => p && p.exists !== false && p.cwd) : []
        if (list.length > 0) return list
        if (activeProjectCwd) {
          return [{ id: activeProjectCwd, cwd: activeProjectCwd, name: activeProjectCwd.split(/[\\/]/).pop() || activeProjectCwd }]
        }
        return []
      }, [projects, activeProjectCwd])
      const currentProject = useMemo(() => (
        availableProjects.find(p => activeProjectCwd && p.cwd.toLowerCase() === activeProjectCwd.toLowerCase()) || availableProjects[0] || null
      ), [availableProjects, activeProjectCwd])
      const activeProjectName = currentProject?.name || (activeProjectCwd ? activeProjectCwd.split(/[\\/]/).pop() || activeProjectCwd : '当前项目')
      const importScope = scopeFilter === 'project' ? 'project' : 'global'
      const sourceLabels = {
        'project-agents': '项目 · .agents/skills',
        'project-codex': '项目 · .codex/skills',
        'global-agents': '个人 · .agents/skills',
        'global-codex': '个人 · .codex/skills',
        'global-custom': '个人 · CODEX_HOME/skills',
      }
      const isProject = skill => String(skill.source ?? '').startsWith('project-')
      const projectCount = useMemo(() => skills.filter(isProject).length, [skills])
      const personalCount = skills.length - projectCount
      const enabledCount = useMemo(
        () => (useAllSkills ? skills.length : skills.filter(s => selectedSet.has(s.path)).length),
        [skills, useAllSkills, selectedSet],
      )
      const allSelected = skills.length > 0 && (useAllSkills || skills.every(s => selectedSet.has(s.path)))
      const visible = useMemo(() => {
        const needle = query.trim().toLowerCase()
        return skills.filter(skill => {
          if (scopeFilter === 'project' && !isProject(skill)) return false
          if (scopeFilter === 'personal' && isProject(skill)) return false
          if (needle === '') return true
          const haystack = [skill.name, skill.description, sourceLabels[skill.source] ?? '', skill.path].join(' ').toLowerCase()
          return haystack.includes(needle)
        })
      }, [skills, query, scopeFilter])
      const toggleAll = () => {
        if (allSelected) {
          onSaveSkills({ useAllSkills: false, skillPaths: [] })
        } else {
          onSaveSkills({ useAllSkills: true, skillPaths: skills.map(s => s.path) })
        }
      }
      const toggleOne = (skillPath, nextEnabled) => {
        const currentEnabled = useAllSkills ? skills.map(s => s.path) : [...selectedSet]
        const nextPaths = nextEnabled
          ? [...new Set([...currentEnabled, skillPath])]
          : currentEnabled.filter(p => p !== skillPath)
        onSaveSkills({ useAllSkills: false, skillPaths: nextPaths })
      }
      const actionBusy = busy || importingSkill === true
      return h('div', { className: 'bf-page-scroll' },
        h('div', { className: 'bf-skills-page' },
          h('div', { className: 'bf-page-head' },
            h('div', null,
              h('h1', { className: 'bf-page-title' }, '技能'),
              h('p', { className: 'bf-page-subtitle' }, nativeView ? '接手缺陷时，插件将选中的技能路径提供给 ChatGPT。' : settings.manageSkills ? '仅使用工作台选中的技能。' : '当前遵循 Codex 的技能配置。选择技能将开启工作台管控。'),
            ),
            h('div', { className: 'bf-row bf-row--tight bf-skills-head-actions' },
              h('label', { className: 'bf-row', title: nativeView ? '关闭后由当前 ChatGPT 会话选择技能' : '关闭后遵循 Codex 客户端的技能配置' },
                '工作台管控技能', h(Switch, { checked: settings.manageSkills === true, disabled: actionBusy,
                  ariaLabel: '工作台管控技能', onChange: manageSkills => onSaveSkills({ manageSkills }) })),
              h(Button, { disabled: actionBusy, onClick: onRescan }, '刷新技能'),
              h('div', { className: 'bf-skill-import-wrap', ref: importMenuRef },
                h('button', {
                  type: 'button',
                  className: 'bf-btn bf-btn--dark bf-skill-import-btn',
                  disabled: actionBusy,
                  'aria-haspopup': 'menu',
                  'aria-expanded': importMenuOpen ? 'true' : 'false',
                  title: importScope === 'project'
                    ? `导入技能到当前项目（${activeProjectName}/.codex/skills）`
                    : '导入技能到全局 .codex/skills',
                  onClick: () => setImportMenuOpen(open => !open),
                },
                  importingSkill ? '导入中…' : '导入技能',
                  navIcon('chevron-down'),
                ),
                importMenuOpen && h('div', { className: 'bf-skill-import-menu', role: 'menu' },
                  h('div', { className: 'bf-skill-import-target' },
                    importScope === 'project'
                      ? `目标位置：${activeProjectName}/.codex/skills`
                      : '目标位置：全局 .codex/skills',
                  ),
                  h('button', {
                    type: 'button',
                    role: 'menuitem',
                    className: 'bf-skill-import-option',
                    onClick: () => {
                      setImportMenuOpen(false)
                      if (onImportSkillFolder) onImportSkillFolder(importScope)
                    },
                  }, '导入技能文件夹'),
                  h('button', {
                    type: 'button',
                    role: 'menuitem',
                    className: 'bf-skill-import-option',
                    onClick: () => {
                      setImportMenuOpen(false)
                      skillFileInputRef.current?.click()
                    },
                  }, '导入压缩包 / Markdown (.zip / .md)'),
                ),
              ),
              h('input', {
                ref: skillFileInputRef,
                type: 'file',
                accept: '.zip,.md',
                hidden: true,
                onChange: event => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file && onImportSkillFile) onImportSkillFile(importScope, file)
                },
              }),
            ),
          ),
          h('div', { className: 'bf-skills-toolbar' },
            h('div', { className: 'bf-skills-tabs', role: 'tablist', 'aria-label': '技能来源筛选' },
              [
                ['all', '全部技能', skills.length],
                ['project', '项目', projectCount],
                ['personal', '个人', personalCount],
              ].map(([id, label, count]) => h('button', {
                key: id,
                type: 'button',
                role: 'tab',
                'aria-selected': scopeFilter === id ? 'true' : 'false',
                className: `bf-skills-tab${scopeFilter === id ? ' bf-skills-tab--active' : ''}`,
                onClick: () => setScopeFilter(id),
              }, label, h('span', { className: 'bf-skills-tab-count' }, count))),
              h('span', { className: 'bf-skills-enabled-hint' }, `已启用 ${enabledCount}/${skills.length}`),
            ),
            h('div', { className: 'bf-skills-controls' },
              scopeFilter === 'project' && availableProjects.length > 0 && h('select', {
                className: 'bf-select bf-skills-project-select',
                'aria-label': '选择技能所属项目',
                value: currentProject?.cwd || activeProjectCwd || '',
                disabled: actionBusy,
                title: currentProject?.cwd || activeProjectCwd || '',
                onChange: event => {
                  const chosen = availableProjects.find(p => p.cwd === event.target.value)
                  if (chosen && onSelectProject) {
                    try { sessionStorage.setItem('git-bugfix:skills-scope:v1', 'project') } catch {}
                    onSelectProject(chosen)
                  }
                },
              },
                availableProjects.map(proj => h('option', { key: proj.id || proj.cwd, value: proj.cwd },
                  proj.name || proj.cwd.split(/[\\/]/).pop() || proj.cwd,
                )),
              ),
              h('button', {
                type: 'button',
                className: `bf-btn${allSelected ? '' : ' bf-btn--soft'} bf-skills-toggle-all`,
                disabled: actionBusy || skills.length === 0,
                onClick: toggleAll,
                'aria-pressed': allSelected ? 'true' : 'false',
                title: '一键勾选/取消勾选全部 skill',
              }, allSelected ? '一键取消勾选skill' : '一键勾选skill'),
              h('div', { className: 'bf-skill-search' },
                navIcon('search'),
                h('input', {
                  type: 'search',
                  value: query,
                  placeholder: '搜索技能',
                  'aria-label': '搜索技能',
                  onChange: event => setQuery(event.target.value),
                }),
              ),
            ),
          ),
          skills.length === 0
            ? h('div', { className: 'bf-empty' },
              h('div', { className: 'bf-empty-title' }, '暂未发现可用技能'),
              h('div', { className: 'bf-empty-detail' }, '可将技能放入项目或用户全局的 .agents/skills、.codex/skills 目录，然后点击右上角「刷新技能」。'),
            )
            : visible.length === 0
              ? h('div', { className: 'bf-empty' },
                h('div', { className: 'bf-empty-title' }, '没有匹配的技能'),
              )
              : h('div', { className: 'bf-skill-list' },
                visible.map(skill => {
                  const enabled = useAllSkills || selectedSet.has(skill.path)
                  const scopeText = isProject(skill) ? '项目' : '个人'
                  const sourceDetail = sourceLabels[skill.source] ?? skill.source
                  return h('div', { key: skill.path, className: 'bf-skill-item' },
                    h('div', { className: 'bf-skill-avatar', 'aria-hidden': true }, navIcon('skill-cube')),
                    h('div', { className: 'bf-skill-meta' },
                      h('div', { className: 'bf-skill-name', title: skill.name }, skill.name),
                      h('div', { className: 'bf-skill-desc', title: skill.description ? `${skill.description}\n${skill.path}` : skill.path },
                        skill.description || skill.path),
                    ),
                    h('div', { className: 'bf-skill-end' },
                      h('span', { className: 'bf-skill-scope', title: `${sourceDetail}\n${skill.path}` }, scopeText),
                      h(Switch, {
                        checked: enabled,
                        disabled: busy,
                        ariaLabel: `启用技能 ${skill.name}`,
                        onChange: next => toggleOne(skill.path, next),
                      }),
                    ),
                  )
                }),
              ),
        ),
      )
    }

    const effortNames = {
      none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高',
      xhigh: '超高', max: '最高', ultra: '极致', persistent: '持续',
    }

    function compactModelName(name) {
      return name.replace(/^GPT-(\d+(?:\.\d+)?)[ -](Sol|Astra|Luna|Terra)$/i, 'GPT-$1 $2')
    }

    function reasoningFor(catalog, id, requested) {
      const model = catalog?.models?.find(item => item.id === (id || catalog.defaultModel))
      const levels = catalog?.api ? [] : model?.supportedReasoningEfforts ?? []
      const adjustable = levels.length > 1
      function compatible(value) {
        if (!value || !adjustable) return ''
        if (levels.includes(value)) return value
        if (model.defaultReasoningEffort) return model.defaultReasoningEffort
        const order = Object.keys(effortNames)
        const distance = level => Math.abs(order.indexOf(level) - order.indexOf(value))
        return levels.reduce((a, b) => distance(a) <= distance(b) ? a : b)
      }
      const override = compatible(requested)
      const preferred = compatible(catalog?.defaultReasoningEffort) || model?.defaultReasoningEffort
      // Older catalogs can advertise choices without naming the default.
      const current = override || preferred || (levels.length === 1 ? levels[0] : '')
      const name = effortNames[current] || (adjustable ? '默认' : '')
      return { levels, adjustable, override, preferred, current, name,
        tiers: model?.serviceTiers ?? [], description: model?.effortDescriptions?.[current] }
    }

    function useModelCatalog(disabled = nativeView) {
      const [revision, refresh] = useState(0)
      const [catalog, setCatalog] = useState(null)
      useEffect(() => {
        if (disabled) return
        const controller = new AbortController()
        const url = activeProjectId === defaultProjectId ? API.models : withProject(API.models)
        fetch(url, { signal: controller.signal })
          .then(response => response.json())
          .then(result => {
            if (!controller.signal.aborted) setCatalog(result)
          })
          .catch(() => {
            if (!controller.signal.aborted) setCatalog({ error: '加载模型失败，请刷新重试。' })
          })
        return () => controller.abort()
      }, [revision, activeProjectId, disabled])
      useEffect(() => {
        const reload = () => { if (!document.hidden) refresh(n => n + 1) }
        const timer = setInterval(reload, 30000)
        window.addEventListener('focus', reload)
        return () => { clearInterval(timer); window.removeEventListener('focus', reload) }
      }, [])
      return { catalog, setCatalog, refresh: () => refresh(n => n + 1) }
    }

    function CodexDefaults({ catalog, setCatalog, refresh }) {
      const [draft, setDraft] = useState(null)
      const [saving, setSaving] = useState(false)
      const [notice, setNotice] = useState('')
      const saved = catalog?.userDefaults
      if (!saved && !draft) return null
      const { model, effort } = draft || saved
      const choices = catalog?.models?.filter(item => item.supportedReasoningEfforts?.length) || []
      const levels = choices.find(item => item.id === model)?.supportedReasoningEfforts || []
      const conflict = draft && saved && draft.version !== saved.version
      const disabled = !saved || saving
      function edit(change) {
        setNotice('')
        setDraft({ ...(draft || saved), ...change })
      }
      async function save() {
        setSaving(true)
        try {
          const result = await postJson(undefined, undefined, API.codexDefaults, draft)
          setCatalog({ ok: true, ...result.catalog })
          setDraft(null)
          setNotice(result.effective ? '已写入并核对本项目配置，桌面新会话待验证。' : '已写入本机用户配置，本项目存在覆盖。')
        } catch (error) { setNotice(error.message) }
        finally { setSaving(false); refresh() }
      }
      return h('div', { className: 'bf-setting-list' },
        h('div', { className: 'bf-setting-row' },
          h('div', { className: 'bf-setting-info' },
            h('label', { className: 'bf-setting-label', htmlFor: 'bf-default-model' }, '本机默认模型'),
            h('div', { className: 'bf-setting-desc' }, '保存会影响共用本机 Codex 配置的其他项目及新会话。')),
          h('select', { id: 'bf-default-model', className: 'bf-select bf-setting-select', disabled, value: model,
            onChange: event => {
              const id = event.target.value
              edit({ model: id, effort: reasoningFor(catalog, id, effort).current })
            } },
          !levels.length && h('option', { value: model, disabled: true }, model || '未指定'),
          choices.map(item => h('option', { key: item.id, value: item.id }, item.name)))),
        h('div', { className: 'bf-setting-row' },
          h('label', { className: 'bf-setting-label', htmlFor: 'bf-default-effort' }, '默认思考强度'),
          h('select', { id: 'bf-default-effort', className: 'bf-select bf-setting-select', value: effort,
            disabled: disabled || !levels.length, onChange: event => edit({ effort: event.target.value }) },
          !levels.includes(effort) && h('option', { value: effort, disabled: true }, effortNames[effort] || '未指定'),
          levels.map(item => h('option', { key: item, value: item }, effortNames[item] || item)))),
        h('div', { className: 'bf-setting-row' },
          h('div', { className: 'bf-setting-info', role: 'status' },
            conflict && h('div', { className: 'bf-setting-desc' }, '本机配置已变化。当前值为 ' +
              (saved.model || '未指定') + ' · ' + (effortNames[saved.effort] || '未指定')),
            notice && h('div', { className: 'bf-setting-desc' }, notice)),
          conflict ? h('div', { className: 'bf-row' },
            h('button', { type: 'button', className: 'bf-btn', disabled, onClick: () => { setDraft(null); setNotice('') } }, '采用本机值'),
            h('button', { type: 'button', className: 'bf-btn', disabled, onClick: () => edit({ version: saved.version }) }, '保留我的修改'))
            : h('button', { type: 'button', className: 'bf-btn', onClick: save,
              disabled: disabled || !draft || !levels.includes(effort) || (model === saved.model && effort === saved.effort) },
            saving ? '正在核对…' : '保存到本机 Codex')))
    }

    function SettingsPanel({ t, state, busy, onSave, onRescan, onRefreshBrief, incomplete, projects, activeProjectCwd, onSelectProject }) {
      const settings = state.settings ?? {}
      const defaultTemplate = state.defaultCommitTemplate ?? 'fix(bug-{id}): {title}'
      const branches = useMemo(
        () => (state.branches ?? []).slice().sort((left, right) => (right.current === true) - (left.current === true) || left.name.localeCompare(right.name, 'en')),
        [state.branches],
      )
      const autoApply = settings.autoApply !== false
      const verify = settings.verify === true
      const diagnoseMode = settings.diagnoseMode === 'thorough' ? 'thorough' : 'ask_first'
      const subagentProvider = settings.subagentProvider === 'codex' ? 'codex' : 'spawn'
      const targetBranch = branches.some(branch => branch.name === settings.baseBranch) ? settings.baseBranch : ''

      const [parallelInput, setParallelInput] = useState(String(settings.parallel ?? 1))
      const [templateInput, setTemplateInput] = useState(settings.commitTemplate ?? '')
      const [localError, setLocalError] = useState('')
      const parallelTimer = useRef(null)
      const templateTimer = useRef(null)
      const lastSentParallel = useRef(Number(settings.parallel ?? 1))

      useEffect(() => {
        setParallelInput(String(settings.parallel ?? 1))
        lastSentParallel.current = Number(settings.parallel ?? 1)
        setLocalError('')
      }, [state.repo?.root, settings.parallel])

      useEffect(() => {
        setTemplateInput(settings.commitTemplate ?? '')
      }, [state.repo?.root, settings.commitTemplate])

      useEffect(() => () => {
        clearTimeout(parallelTimer.current)
        clearTimeout(templateTimer.current)
      }, [])

      const { catalog, setCatalog, refresh: refreshModels } = useModelCatalog()
      const defaultModel = catalog?.models?.find(item => item.id === catalog.defaultModel)
      const defaultEffort = catalog?.defaultReasoningEffort || defaultModel?.defaultReasoningEffort

      const sampleBug = (state.bugs ?? [])[0]
      const preview = useMemo(() => {
        const values = {
          id: sampleBug !== undefined && sampleBug.id !== '' ? sampleBug.id : '123',
          title: sampleBug !== undefined && sampleBug.title !== '' ? sampleBug.title : '修改某某问题',
          summary: '修复摘要',
          severity: sampleBug?.severity ?? '',
          state: sampleBug?.state ?? '',
          link: sampleBug?.url ?? '',
          date: new Date().toISOString().slice(0, 10),
        }
        const template = templateInput.trim() === '' ? defaultTemplate : templateInput
        let message = template
        for (const key of Object.keys(values)) message = message.split(`{${key}}`).join(String(values[key]))
        const trimmed = message.trim()
        return trimmed === '' ? '（空）' : trimmed.replace(/\n/g, ' ⏎ ')
      }, [templateInput, defaultTemplate, sampleBug])

      const commitParallel = value => {
        clearTimeout(parallelTimer.current)
        const num = Number(value)
        if (!Number.isFinite(num) || num < 1 || num > 8 || Math.floor(num) !== num) {
          setLocalError(t('settings.invalidParallel'))
          return
        }
        setLocalError('')
        if (num !== lastSentParallel.current) {
          lastSentParallel.current = num
          onSave({ parallel: num })
        }
      }

      const onParallelChange = event => {
        const next = event.target.value
        setParallelInput(next)
        clearTimeout(parallelTimer.current)
        const num = Number(next)
        if (next === '' || !Number.isFinite(num) || num < 1 || num > 8 || Math.floor(num) !== num) {
          setLocalError(t('settings.invalidParallel'))
          return
        }
        setLocalError('')
        parallelTimer.current = setTimeout(() => {
          if (num !== lastSentParallel.current) {
            lastSentParallel.current = num
            onSave({ parallel: num })
          }
        }, 250)
      }

      const commitTemplate = value => {
        clearTimeout(templateTimer.current)
        if (value !== (settings.commitTemplate ?? '')) {
          onSave({ commitTemplate: value })
        }
      }

      const onTemplateChange = event => {
        const next = event.target.value
        setTemplateInput(next)
        clearTimeout(templateTimer.current)
        templateTimer.current = setTimeout(() => {
          if (next !== (settings.commitTemplate ?? '')) onSave({ commitTemplate: next })
        }, 500)
      }

      return h('div', { className: 'bf-page-scroll' },
        h('section', { className: `bf-settings-page${incomplete ? ' bf-settings-page--required' : ''}`, 'aria-label': t('settings.title') },
          h('div', { className: 'bf-page-head' },
            h('div', null,
              h('h1', { className: 'bf-page-title' }, t('settings.title')),
              h('p', { className: 'bf-page-subtitle' }, executionNotice),
            ),
          ),
          !targetBranch && h('div', { className: 'bf-banner bf-banner--warn', role: 'alert' }, t('settings.required')),
          localError !== '' && h('div', { className: 'bf-banner bf-banner--error', role: 'alert' }, localError),

          h('div', { className: 'bf-setting-section' },
            h('h2', { className: 'bf-setting-section-title' }, '常规'),
            h('div', { className: 'bf-setting-list' },
              Array.isArray(projects) && projects.length > 0 && h('div', { className: 'bf-setting-row' },
                h('div', { className: 'bf-setting-info' },
                  h('label', { className: 'bf-setting-label', htmlFor: 'bf-setting-project' }, '当前项目'),
                  h('div', { className: 'bf-setting-desc' }, nativeView ? '基线分支和技能选择按项目保存。并行上限和验证选项与网页端共用。' : '基线分支和技能选择按项目保存。其他修复设置和默认访问权限由所有项目共用，已有会话保留原权限。'),
                ),
                h('div', { className: 'bf-setting-control' },
                  h('select', {
                    id: 'bf-setting-project',
                    className: 'bf-select bf-setting-select',
                    value: projects.find(p => p.exists !== false && activeProjectCwd && p.cwd.toLowerCase() === activeProjectCwd.toLowerCase())?.cwd || activeProjectCwd || '',
                    disabled: busy || projects.filter(p => p.exists !== false).length <= 1,
                    title: activeProjectCwd || '',
                    onChange: event => {
                      const chosen = projects.find(p => p.cwd === event.target.value)
                      if (chosen && onSelectProject) onSelectProject(chosen)
                    },
                  },
                  projects.filter(p => p.exists !== false).map(proj => h('option', { key: proj.id || proj.cwd, value: proj.cwd },
                    proj.name || proj.cwd.split(/[\\/]/).pop() || proj.cwd,
                  )),
                  ),
                ),
              ),
              h('div', { className: 'bf-setting-row' },
                h('div', { className: 'bf-setting-info' },
                  h('label', { className: 'bf-setting-label', htmlFor: 'bf-base-branch' }, t('settings.baseBranch')),
                  h('div', { className: 'bf-setting-desc' }, t('settings.baseBranchHint')),
                  branches.length === 0 && h('div', { className: 'bf-field-error', style: { marginTop: '6px' } },
                    h('span', null, t('settings.noBranches')),
                    onRescan !== undefined && h('button', {
                      type: 'button',
                      className: 'bf-btn',
                      style: { marginLeft: '8px' },
                      disabled: busy,
                      onClick: onRescan,
                    }, t('toolbar.rescan')),
                  ),
                ),
                h('div', { className: 'bf-setting-control' },
                  h('select', {
                    id: 'bf-base-branch',
                    className: 'bf-select bf-setting-select',
                    value: targetBranch,
                    disabled: busy,
                    onChange: event => {
                      const next = event.target.value
                      if (next === '') {
                        setLocalError(t('settings.invalidBranch'))
                        return
                      }
                      setLocalError('')
                      onSave({ baseBranch: next })
                    },
                  },
                  h('option', { value: '' }, t('settings.baseBranchPlaceholder')),
                  branches.map(branch => h('option', { key: branch.name, value: branch.name },
                    `${branch.name}${branch.current ? t('settings.branchCurrent') : ''}${branch.checkedOut === 'elsewhere' ? t('settings.branchElsewhere') : ''}`,
                  )),
                  ),
                ),
              ),
              !nativeView && h('div', { className: 'bf-setting-row' },
                h('div', { className: 'bf-setting-info' },
                  h('div', { className: 'bf-setting-label' }, t('settings.autoApply')),
                  h('div', { className: 'bf-setting-desc' }, t('settings.autoApplyHint')),
                ),
                h('div', { className: 'bf-setting-control' },
                  h(Switch, {
                    checked: autoApply,
                    disabled: busy,
                    ariaLabel: t('settings.autoApply'),
                    onChange: next => onSave({ autoApply: next }),
                  }),
                ),
              ),
              h('div', { className: 'bf-setting-row' },
                h('div', { className: 'bf-setting-info' },
                  h('div', { className: 'bf-setting-label' }, t('settings.verify')),
                  h('div', { className: 'bf-setting-desc' }, t('settings.verifyHint')),
                ),
                h('div', { className: 'bf-setting-control' },
                  h(Switch, {
                    checked: verify,
                    disabled: busy,
                    ariaLabel: t('settings.verify'),
                    onChange: next => onSave({ verify: next }),
                  }),
                ),
              ),
              !nativeView && h('div', { className: 'bf-setting-row' },
                h('div', { className: 'bf-setting-info' },
                  h('div', { className: 'bf-setting-label' }, 'Codex 客户端默认设置'),
                  h('div', { className: 'bf-setting-desc', role: 'status' }, catalog?.error || (!catalog ? '正在读取本机 Codex 配置…' :
                    [defaultModel?.name || catalog.defaultModel, effortNames[defaultEffort],
                      accessChoices.find(item => item.id === catalog.defaults?.access)?.name,
                      catalog.desktop?.followUpMode === 'steer' ? '实时引导' : '排队',
                      !web && (catalog.desktop?.showContextUsage === false ? '隐藏上下文用量' : '显示上下文用量')].filter(Boolean).join(' · '))),
                  h('div', { className: 'bf-setting-desc' }, web ? '以上为当前项目配置。' : '以上为当前项目配置。在对话详情中调整仅影响当前线程。')),
                h('button', { type: 'button', className: 'bf-btn', onClick: refreshModels }, '刷新配置')))),
          !nativeView && settings.threadBacked && h(CodexDefaults, { key: activeProjectId, catalog, setCatalog, refresh: refreshModels }),
          !settings.threadBacked && h('div', { className: 'bf-setting-section' },
            h('h2', { className: 'bf-setting-section-title' }, t('settings.composer')),
            h('div', { className: 'bf-setting-list' },
              !web && h('div', { className: 'bf-setting-row' },
                h('div', { className: 'bf-setting-info' },
                  h('div', { className: 'bf-setting-label' }, t('settings.showContextUsage')),
                  h('div', { className: 'bf-setting-desc' }, t('settings.showContextUsageHint'))),
                h(Switch, { checked: settings.showContextUsage !== false, disabled: busy,
                  ariaLabel: t('settings.showContextUsage'), onChange: showContextUsage => onSave({ showContextUsage }) })),
              h('div', { className: 'bf-setting-row' },
                h('div', { className: 'bf-setting-info' },
                  h('div', { className: 'bf-setting-label' }, t('settings.followUpMode')),
                  h('div', { className: 'bf-setting-desc' }, t('settings.followUpModeHint'))),
                h('div', { className: 'bf-follow-up-mode', role: 'group', 'aria-label': t('settings.followUpMode') },
                  ['queue', 'steer'].map(value => h('button', { key: value, type: 'button', disabled: busy,
                    'aria-pressed': (settings.followUpMode ?? 'queue') === value,
                    onClick: () => onSave({ followUpMode: value }) }, t('chat.' + value))))))),

          h('div', { className: 'bf-setting-section' },
            h('h2', { className: 'bf-setting-section-title' }, '高级设置'),
            h('div', { className: 'bf-setting-list' },
              h('div', { className: 'bf-setting-row' },
                h('div', { className: 'bf-setting-info' },
                  h('label', { className: 'bf-setting-label', htmlFor: 'bf-diagnose-mode' }, t('settings.diagnoseMode')),
                  h('div', { className: 'bf-setting-desc' }, t('settings.diagnoseModeHint')),
                ),
                h('div', { className: 'bf-setting-control' },
                  h('select', {
                    id: 'bf-diagnose-mode',
                    className: 'bf-select bf-setting-select',
                    value: diagnoseMode,
                    disabled: busy,
                    onChange: event => onSave({ diagnoseMode: event.target.value }),
                  },
                  h('option', { value: 'ask_first' }, t('settings.diagnoseAskFirst')),
                  h('option', { value: 'thorough' }, t('settings.diagnoseThorough')),
                  ),
                ),
              ),
              h('div', { className: 'bf-setting-row' },
                h('div', { className: 'bf-setting-info' },
                  h('label', { className: 'bf-setting-label', htmlFor: 'bf-parallel' }, t('settings.parallel')),
                  h('div', { className: 'bf-setting-desc' }, t('settings.parallelHint')),
                ),
                h('div', { className: 'bf-setting-control' },
                  h('input', {
                    id: 'bf-parallel',
                    className: 'bf-number',
                    type: 'number',
                    min: 1,
                    max: 8,
                    step: 1,
                    value: parallelInput,
                    'aria-label': t('settings.parallel'),
                    onChange: onParallelChange,
                    onBlur: event => commitParallel(event.target.value),
                  }),
                ),
              ),
              h('div', { className: 'bf-setting-row bf-setting-row--top' },
                h('div', { className: 'bf-setting-info' },
                  h('label', { className: 'bf-setting-label', htmlFor: 'bf-commit-template' }, t('settings.commitTemplate')),
                  h('div', { className: 'bf-setting-desc' }, text(t, 'settings.commitTemplateHint', { template: defaultTemplate })),
                  h('div', { className: 'bf-field-preview', style: { marginTop: '4px' } }, `${t('settings.commitPreview')}${preview}`),
                ),
                h('div', { className: 'bf-setting-control' },
                  h('textarea', {
                    id: 'bf-commit-template',
                    className: 'bf-textarea bf-setting-textarea',
                    rows: 2,
                    value: templateInput,
                    placeholder: defaultTemplate,
                    onChange: onTemplateChange,
                    onBlur: event => commitTemplate(event.target.value),
                  }),
                ),
              ),
              !nativeView && h('div', { className: 'bf-setting-row' },
                h('div', { className: 'bf-setting-info' },
                  h('label', { className: 'bf-setting-label', htmlFor: 'bf-provider' }, t('settings.subagentProvider')),
                  h('div', { className: 'bf-setting-desc' }, t('settings.subagentProviderHint')),
                ),
                h('div', { className: 'bf-setting-control' },
                  h('select', {
                    id: 'bf-provider',
                    className: 'bf-select bf-setting-select',
                    value: subagentProvider,
                    disabled: true,
                  },
                  h('option', { value: 'codex' }, t('settings.subagentProviderCodex')),
                  ),
                ),
              ),
              !nativeView && h('div', { className: 'bf-setting-row' },
                h('div', { className: 'bf-setting-info' },
                  h('div', { className: 'bf-setting-label' }, t('settings.briefTitle')),
                  h('div', { className: 'bf-setting-desc' }, state.repoBrief?.text
                    ? text(t, 'settings.briefCached', {
                        time: Number.isFinite(state.repoBrief.generatedAt) && state.repoBrief.generatedAt > 0
                          ? new Date(state.repoBrief.generatedAt).toLocaleString()
                          : '刚刚',
                      })
                    : t('settings.briefEmpty')),
                ),
                h('div', { className: 'bf-setting-control' },
                  onRefreshBrief !== undefined && h('button', {
                    type: 'button',
                    className: 'bf-btn',
                    disabled: busy,
                    onClick: onRefreshBrief,
                  }, t('settings.briefRefresh')),
                ),
              ),
            ),
          ),
        ),
      )
    }

    /**
     * Read pasted image files from a clipboard event as base64 payloads.
     * @param {ClipboardEvent} event - paste event.
     * @param {number} currentCount - already attached image count.
     * @returns {Promise<Array<{ name: string, mime: string, dataBase64: string, previewUrl: string }>>} parsed images.
     */
    async function readClipboardImages(event, currentCount) {
      const items = event?.clipboardData?.items
      if (!items || currentCount >= 4) return []
      const allowed = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
      const files = []
      for (const item of items) {
        if (item.kind === 'file' && allowed.has(item.type)) {
          const file = item.getAsFile()
          if (file && file.size <= 4 * 1024 * 1024) files.push(file)
        }
      }
      if (files.length === 0) return []
      event.preventDefault()
      const slots = Math.max(0, 4 - currentCount)
      const picked = files.slice(0, slots)
      return Promise.all(picked.map(file => new Promise(resolve => {
        const reader = new FileReader()
        reader.onload = () => {
          const dataUrl = typeof reader.result === 'string' ? reader.result : ''
          resolve({
            name: file.name || `screenshot-${Date.now()}.png`,
            mime: file.type || 'image/png',
            dataBase64: dataUrl,
            previewUrl: dataUrl,
          })
        }
        reader.onerror = () => resolve(null)
        reader.readAsDataURL(file)
      }))).then(list => list.filter(Boolean))
    }

    /**
     * Render the ad-hoc text import form.
     * @param {object} props - form facts.
     * @returns {object} element.
     */
    function TextImportPanel({ t, busy, onSubmit, onCancel }) {
      const [title, setTitle] = useState('')
      const [content, setContent] = useState('')
      const [images, setImages] = useState([])
      const [mode, setMode] = useState('append')
      const [localError, setLocalError] = useState('')
      const onPaste = async event => {
        const added = await readClipboardImages(event, images.length)
        if (added.length > 0) setImages(prev => [...prev, ...added].slice(0, 4))
      }
      const submit = async () => {
        if (title.trim() === '' && content.trim() === '') {
          setLocalError(t('textImport.empty'))
          return
        }
        setLocalError('')
        const ok = await onSubmit({
          title,
          content,
          mode,
          images: images.map(img => ({ name: img.name, mime: img.mime, dataBase64: img.dataBase64 })),
        })
        if (ok) {
          setTitle('')
          setContent('')
          setImages([])
        }
      }
      return h('section', { className: 'bf-settings-panel', 'aria-label': t('textImport.title') },
        h('div', { className: 'bf-settings-head' },
          h('span', { className: 'bf-settings-title' }, t('textImport.title')),
          h('span', { className: 'bf-muted' }, t('toolbar.importTextHint')),
        ),
        h('div', { className: 'bf-settings-grid' },
          h('label', { className: 'bf-field bf-field--wide' },
            h('span', { className: 'bf-field-label' }, t('textImport.summaryLabel')),
            h('input', {
              className: 'bf-search',
              style: { width: '100%', boxSizing: 'border-box' },
              type: 'text',
              value: title,
              disabled: busy,
              placeholder: t('textImport.summaryPlaceholder'),
              onChange: event => {
                setTitle(event.target.value)
                setLocalError('')
              },
            }),
          ),
          h('label', { className: 'bf-field bf-field--wide' },
            h('span', { className: 'bf-field-label' }, t('textImport.contentLabel')),
            h('textarea', {
              className: 'bf-textarea',
              rows: 4,
              value: content,
              disabled: busy,
              placeholder: t('textImport.contentPlaceholder'),
              onPaste,
              onChange: event => {
                setContent(event.target.value)
                setLocalError('')
              },
            }),
            h('span', { className: 'bf-field-hint' }, t('bug.pasteImageHint')),
          ),
          images.length > 0 && h('div', { className: 'bf-field bf-field--wide' },
            h('span', { className: 'bf-muted' }, text(t, 'bug.imagesLabel', { count: images.length })),
            h('div', { className: 'bf-thumbs' }, images.map((img, idx) => h('div', { key: idx, className: 'bf-thumb' },
              h('img', { className: 'bf-thumb-img', src: img.previewUrl, alt: img.name }),
              h('button', {
                type: 'button',
                className: 'bf-thumb-remove',
                onClick: () => setImages(prev => prev.filter((_, i) => i !== idx)),
                'aria-label': 'Remove image',
              }, '×'),
            ))),
          ),
        ),
        localError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, localError),
        h('div', { className: 'bf-settings-actions bf-row' },
          h('select', {
            className: 'bf-select',
            value: mode,
            disabled: busy,
            'aria-label': t('import.mode'),
            onChange: event => setMode(event.target.value === 'replace' ? 'replace' : 'append'),
          },
          h('option', { value: 'append' }, t('import.append')),
          h('option', { value: 'replace' }, t('import.replace')),
          ),
          h('button', { type: 'button', className: 'bf-btn bf-btn--primary', disabled: busy, onClick: submit }, t('textImport.submit')),
          h('button', { type: 'button', className: 'bf-btn', disabled: busy, onClick: onCancel }, t('textImport.cancel')),
        ),
      )
    }

    /** Decide whether one stored attachment renders as an image thumbnail. */
    const isImageAttachment = att => typeof att?.mime === 'string' && att.mime.toLowerCase().startsWith('image/')

    /**
     * Render the export-folder import form.
     * @param {object} props - form facts.
     * @returns {object} element.
     */
    function FolderImportPanel({ t, busy, initialMode = 'replace', onSubmit, onCancel }) {
      const [folderPath, setFolderPath] = useState('')
      const [mode, setMode] = useState(initialMode)
      const [localError, setLocalError] = useState('')
      const submit = async () => {
        if (folderPath.trim() === '') {
          setLocalError(t('folder.empty'))
          return
        }
        setLocalError('')
        await onSubmit({ folderPath: folderPath.trim(), mode })
      }
      return h('section', { className: 'bf-settings-panel', 'aria-label': t('folder.title') },
        h('div', { className: 'bf-settings-head' },
          h('span', { className: 'bf-settings-title' }, t('folder.title')),
          h('span', { className: 'bf-muted' }, t('folder.hint')),
        ),
        h('div', { className: 'bf-settings-grid' },
          h('label', { className: 'bf-field bf-field--wide' },
            h('span', { className: 'bf-field-label' }, t('folder.pathLabel')),
            h('input', {
              className: 'bf-search',
              style: { width: '100%', boxSizing: 'border-box' },
              type: 'text',
              value: folderPath,
              disabled: busy,
              placeholder: t('folder.pathPlaceholder'),
              spellCheck: false,
              onChange: event => {
                setFolderPath(event.target.value)
                setLocalError('')
              },
              onKeyDown: event => {
                if (event.key === 'Enter' && !busy) void submit()
              },
            }),
          ),
        ),
        localError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, localError),
        h('div', { className: 'bf-settings-actions bf-row' },
          h('select', {
            className: 'bf-select',
            value: mode,
            disabled: busy,
            'aria-label': t('import.mode'),
            onChange: event => setMode(event.target.value === 'append' ? 'append' : 'replace'),
          },
          h('option', { value: 'replace' }, t('import.replace')),
          h('option', { value: 'append' }, t('import.append')),
          ),
          h('button', { type: 'button', className: 'bf-btn bf-btn--primary', disabled: busy, onClick: submit }, busy ? t('folder.importing') : t('folder.submit')),
          h('button', { type: 'button', className: 'bf-btn', disabled: busy, onClick: onCancel }, t('folder.cancel')),
        ),
      )
    }

    function cleanCommandText(command) {
      return String(command || '')
        .replace(/^"[^"]*\\(?:pwsh|powershell)\.exe"\s+(?:-NoProfile\s+)?-Command\s+/i, '')
        .replace(/^(?:pwsh|powershell)(?:\.exe)?\s+(?:-NoProfile\s+)?-Command\s+/i, '')
        .replace(/^\/bin\/(?:bash|sh|zsh)\s+-(?:l?c)\s+/i, '')
        .replace(/\s+/g, ' ')
        .trim()
    }

    function formatStepDuration(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 1000) return ''
      const totalSeconds = Math.round(ms / 1000)
      if (totalSeconds < 60) return totalSeconds + 's'
      const minutes = Math.floor(totalSeconds / 60)
      const seconds = totalSeconds % 60
      return seconds ? minutes + 'm ' + seconds + 's' : minutes + 'm'
    }

    function mergeConversationMessages(prev, incoming) {
      if (!Array.isArray(incoming) || !incoming.length) return prev
      const next = prev.slice()
      for (const item of incoming) {
        if (item?.role === 'step-update' && item.id) {
          for (let i = next.length - 1; i >= 0; i--) {
            const existing = next[i]
            if (existing?.role === 'step' && existing.id === item.id) {
              const durationMs = typeof item.durationMs === 'number'
                ? item.durationMs
                : (typeof item.at === 'number' && typeof existing.at === 'number'
                  ? Math.max(0, item.at - existing.at) : existing.durationMs)
              next[i] = {
                ...existing,
                ...(item.kind ? { kind: item.kind } : {}),
                status: item.status || 'completed',
                ...(typeof item.exitCode === 'number' ? { exitCode: item.exitCode } : {}),
                ...(durationMs !== undefined ? { durationMs } : {}),
              }
              break
            }
          }
          continue
        }
        next.push(item)
      }
      return next
    }

    function groupTimelineEntries(messages, active) {
      const entries = []
      if (!Array.isArray(messages)) return entries
      for (let i = 0; i < messages.length; i++) {
        const msg = messages[i]
        if (!msg) continue
        if (msg.role === 'user' || msg.role === 'assistant' || msg.role === 'error') {
          entries.push({ type: 'message', key: 'msg-' + i, role: msg.role, text: msg.text })
          continue
        }
        if (msg.role !== 'step') continue
        const kind = msg.kind || 'command'
        const status = !active && msg.status === 'running' ? 'completed' : (msg.status || 'completed')
        const step = { ...msg, kind, status, stepKey: msg.id || ('step-' + i) }
        const last = entries.at(-1)
        if (last?.type === 'step-group' && last.kind === kind) {
          last.steps.push(step)
          if (status === 'running') last.running = true
        } else {
          entries.push({
            type: 'step-group',
            kind,
            groupKey: msg.id || ('group-' + i),
            steps: [step],
            running: status === 'running',
          })
        }
      }
      return entries
    }

    function stepIcon(kind) {
      if (kind === 'image') {
        return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, 'aria-hidden': true },
          h('rect', { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2 }),
          h('circle', { cx: 5.5, cy: 6, r: 1.1 }),
          h('path', { d: 'M2.5 11.5 6 8l2.5 2.5 2-2 3 3' }))
      }
      if (kind === 'change') {
        return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, 'aria-hidden': true },
          h('path', { d: 'M3.5 2h6l3 3v9h-9z' }),
          h('path', { d: 'M9.5 2v3h3M5.5 8.5h5M5.5 11h3.5' }))
      }
      if (kind === 'mcp') {
        return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, 'aria-hidden': true },
          h('path', { d: 'M10.5 2.5a3 3 0 0 0-3.7 3.7L2.7 10.3a1.2 1.2 0 1 0 1.7 1.7l4.1-4.1a3 3 0 0 0 3.7-3.7l-1.5 1.5-1.7-1.7z' }))
      }
      return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, 'aria-hidden': true },
        h('rect', { x: 1.5, y: 1.5, width: 13, height: 13, rx: 3 }),
        h('path', { d: 'M4.5 5.5 7 8l-2.5 2.5M8 10.5h3.5' }))
    }

    function stepChevron() {
      return h('svg', { className: 'chat-step-chevron', width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': true },
        h('path', { d: 'M4.5 6.5 8 10l3.5-3.5' }))
    }

    function stepLabel(step) {
      const dur = formatStepDuration(step.durationMs)
      if (step.kind === 'mcp') {
        const prefix = step.status === 'running' ? '正在调用工具 '
          : step.status === 'failed' ? (dur ? '已在 ' + dur + ' 内调用工具（失败） ' : '调用工具失败 ')
          : (dur ? '已在 ' + dur + ' 内调用工具 ' : '已调用工具 ')
        return { prefix, summary: String(step.text || '').trim(), raw: String(step.text || '') }
      }
      if (step.kind === 'change') {
        const verb = step.changeKind === 'add' ? '已新增文件 ' : step.changeKind === 'delete' ? '已删除文件 ' : '已修改文件 '
        return { prefix: verb, summary: String(step.text || '').trim(), raw: String(step.text || '') }
      }
      if (step.kind === 'image') {
        const prefix = step.status === 'running' ? '正在查看图像 ' : '已查看图像 '
        return { prefix, summary: String(step.text || '').trim(), raw: String(step.text || '') }
      }
      const summary = cleanCommandText(step.text)
      const prefix = step.status === 'running' ? '正在运行 '
        : step.status === 'failed' ? (dur ? '已在 ' + dur + ' 内运行（失败） ' : '运行失败 ')
        : (dur ? '已在 ' + dur + ' 内运行 ' : '已运行 ')
      return { prefix, summary, raw: String(step.text || '') }
    }

    function StepRow({ step, expanded, onToggle }) {
      const { prefix, summary, raw } = stepLabel(step)
      const dur = formatStepDuration(step.durationMs)
      const metaParts = []
      if (step.status === 'running') metaParts.push('执行中')
      else if (step.status === 'failed') metaParts.push('执行失败')
      if (dur) metaParts.push('耗时 ' + dur)
      if (typeof step.exitCode === 'number') metaParts.push('退出码 ' + step.exitCode)
      if (step.kind === 'change' && step.changeKind) {
        const kindMap = { add: '新增', delete: '删除', update: '修改' }
        metaParts.push('类型：' + (kindMap[step.changeKind] || step.changeKind))
      }
      return h('div', { className: 'chat-step-item' + (step.status === 'running' ? ' is-running' : '') + (step.status === 'failed' ? ' is-failed' : '') },
        h('button', {
          type: 'button',
          className: 'chat-step-row',
          'aria-expanded': expanded,
          title: summary || raw,
          onClick: onToggle,
        },
          stepIcon(step.kind),
          h('span', { className: 'chat-step-text' },
            h('span', { className: 'chat-step-prefix' }, prefix),
            h('span', { className: 'chat-step-summary' }, summary || raw)),
          step.status === 'running' && h('span', { className: 'chat-pulse', 'aria-hidden': true })),
        expanded && h('div', { className: 'chat-step-detail' },
          metaParts.length > 0 && h('div', { className: 'chat-step-meta' },
            metaParts.map((part, idx) => h('span', { key: idx }, part))),
          h('pre', { className: 'chat-step-code' }, raw)))
    }

    function ExecutionStepGroup({ group, expanded, onToggleGroup, stepOpen, onToggleStep }) {
      const count = group.steps.length
      if (group.kind === 'command' && count === 1 && group.running) {
        const only = group.steps[0]
        return h('div', { className: 'chat-steps chat-steps-single' },
          h(StepRow, { step: only, expanded: !!stepOpen[only.stepKey], onToggle: () => onToggleStep(only.stepKey) }))
      }
      const title = group.kind === 'image' ? ('已查看 ' + count + ' 张图像')
        : group.kind === 'change' ? ('已修改 ' + count + ' 个文件')
        : group.kind === 'mcp' ? (group.running ? '正在调用工具' : (!expanded && count > 1 ? '调用了 ' + count + ' 个工具' : '调用了工具'))
        : (group.running ? '正在运行命令' : (!expanded && count > 1 ? '运行了 ' + count + ' 条命令' : '运行了命令'))
      return h('div', { className: 'chat-steps' + (group.running ? ' is-running' : '') },
        h('button', {
          type: 'button',
          className: 'chat-steps-toggle',
          'aria-expanded': expanded,
          onClick: onToggleGroup,
        },
          stepIcon(group.kind),
          h('span', null, title),
          stepChevron()),
        expanded && h('div', { className: 'chat-steps-list' },
          group.steps.map(step => h(StepRow, {
            key: step.stepKey,
            step,
            expanded: !!stepOpen[step.stepKey],
            onToggle: () => onToggleStep(step.stepKey),
          }))))
    }

    function ConversationActivity({ command, preparing }) {
      if (!command) return h('div', { className: 'chat-activity', role: 'status' },
        h('span', { className: 'chat-pulse', 'aria-hidden': true }), preparing ? '正在准备修复…' : '思考中…')
      const preview = cleanCommandText(command)
      return h('div', { className: 'chat-activity', role: 'status' },
        stepIcon('command'),
        h('span', { title: preview }, '正在运行 ', preview))
    }

    const accessChoices = [
      { id: 'read', name: '只读', hint: '仅读取文件，需要写入时请求批准' },
      { id: 'request', name: '按需审批', hint: '编辑工作区外的文件或访问网络前询问' },
      { id: 'auto', name: '自动审批', hint: '由 Codex 自动审查风险，必要时询问' },
      { id: 'full', name: '完全访问', hint: '无需批准即可访问互联网和电脑上的任何文件' },
    ]

    function chatIcon(path) {
      return h('svg', { width: 17, height: 17, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: path }))
    }

    function ReasoningCard({ caption, reasoning, onEffort, onModels, tier, onTier, prior }) {
      const { levels, current, name, preferred, tiers, description } = reasoning
      const hasPersistent = levels.includes('persistent')
      const speeds = [{ id: 'default', name: '标准' }, ...tiers]
      const speed = Math.max(0, speeds.findIndex(item => item.id === tier))
      const next = speeds[(speed + 1) % speeds.length]
      const persistent = hasPersistent && current === 'persistent'
      const stops = hasPersistent ? levels.filter(level => level !== 'persistent') : levels
      const values = stops
      const level = persistent ? (values.includes(prior.current) ? prior.current : values.includes(preferred) ? preferred : stops.at(-1)) : current
      const index = Math.max(0, values.indexOf(level))
      const max = values.length - 1
      function togglePersistent() {
        if (!persistent) prior.current = current
        onEffort(persistent ? level : 'persistent')
      }
      return h('div', { className: 'chat-options chat-effort', role: 'group', 'aria-label': '模型与思考强度', tabIndex: -1 },
        tiers.length > 0 && h('button', { type: 'button', className: 'effort-speed',
          title: [speeds[speed].name, speeds[speed].description, '切换到 ' + next.name].filter(Boolean).join(' · '),
          'aria-label': '速度档位 ' + speeds[speed].name, 'aria-pressed': speed > 0, onClick: () => onTier(next.id) },
          chatIcon('M14 2L4 14h7l-1 8 10-12h-7z'), speed > 0 && h('small', null, speeds[speed].name)),
        h('strong', { title: description }, name),
        h('button', { type: 'button', onClick: onModels, title: '选择修复模型' },
          h('span', null, caption), chatIcon('M9 6l6 6-6 6')),
        h('div', { className: 'effort-controls' },
          max >= 0 && h('div', { className: 'effort-track', style: { '--progress': max ? index / max : 0 } },
            h('div', { className: 'effort-ticks', 'aria-hidden': true },
              values.map((value, i) => h('i', { key: value, 'data-filled': i < index }))),
            h('input', { type: 'range', min: 0, max, step: 1, value: index, autoFocus: true, title: description,
              'aria-label': '思考强度', 'aria-valuetext': name,
              onPointerDown: event => { event.currentTarget.dataset.pointer = '' },
              onKeyDown: event => { delete event.currentTarget.dataset.pointer },
              onBlur: event => { delete event.currentTarget.dataset.pointer },
              onChange: event => onEffort(values[event.target.valueAsNumber]) })),
          hasPersistent && h('button', { type: 'button', className: 'effort-persistent',
            'aria-label': '持续思考', 'aria-pressed': persistent, title: '持续思考（Persistent）', onClick: togglePersistent },
            chatIcon('M12 12C9 8 8 8 6 8a4 4 0 1 0 0 8c2 0 3 0 6-4s4-4 6-4a4 4 0 1 1 0 8c-2 0-3 0-6-4'))))
    }

    function ComposerMenu({ label, title, caption, choices, value, onChange, disabled, children, kind, reasoning, onEffort, tier, onTier }) {
      const prior = useRef('')
      const showCard = reasoning?.adjustable || reasoning?.tiers?.length
      const [open, setOpen] = useState(false)
      const [showModels, setShowModels] = useState(false)
      useEffect(() => { if (disabled) setOpen(false) }, [disabled])
      const name = reasoning?.name
      const summary = caption + (name ? ' ' + name : '')
      const button = useRef(null)
      const root = useRef(null)
      useEffect(() => {
        if (!open) return
        const outside = event => { if (!root.current?.contains(event.target)) setOpen(false) }
        document.addEventListener('pointerdown', outside)
        return () => document.removeEventListener('pointerdown', outside)
      }, [open])
      const close = () => { setOpen(false); button.current.focus() }
      return h('div', { ref: root, className: 'chat-picker chat-' + kind,
        onBlur: e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) },
        onKeyDown: e => {
          if (open && e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            close()
          }
        } },
        h('button', { ref: button, type: 'button', disabled, 'aria-label': label, 'aria-expanded': open && !disabled,
          'aria-description': summary, title: label + ' · ' + summary, 'data-full': kind === 'access' && value === 'full',
          onClick: () => { setShowModels(false); setOpen(!open) } },
          tier && tier !== 'default' && h('i', { className: 'speed-badge', title: tier }, 'ϟ'),
          h('span', null, caption), name && h('strong', null, name)),
        open && !disabled && (showCard && !showModels
          ? h(ReasoningCard, { caption, reasoning, onEffort, tier, onTier, prior, onModels: () => setShowModels(true) })
          : h('div', { className: 'chat-options', role: 'group', 'aria-label': title, tabIndex: -1 },
          showCard
            ? h('button', { type: 'button', className: 'chat-model-back', autoFocus: true,
              onClick: () => setShowModels(false) }, chatIcon('M15 6l-6 6 6 6'), summary)
            : h('div', { className: 'chat-options-title' }, title),
          choices.map(item => h('button', { type: 'button', key: item.id, 'aria-pressed': item.id === value,
            'data-full': kind === 'access' && item.id === 'full',
            onClick: () => { onChange(item.id); close() } },
            h('span', null, item.name, item.hint && h('small', null, item.hint)),
            item.id === value && chatIcon('M5 12l4 4L19 6'))),
          children)))
    }

    function useDictation(input, setDraft, setError) {
      const engine = useRef(null)
      const [listening, setListening] = useState(false)
      const [preview, setPreview] = useState('')
      useEffect(() => () => {
        const current = engine.current
        engine.current = null
        current?.abort()
      }, [])
      function toggle() {
        if (engine.current) {
          engine.current.stop()
          return
        }
        setError('')
        input.current.focus()
        const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
        if (!Recognition) return setError('浏览器不支持语音识别。可在 Windows 中按 Win + H 听写。')
        const { value, selectionStart, selectionEnd } = input.current
        const before = value.slice(0, selectionStart)
        const after = value.slice(selectionEnd)
        const limit = 4000 - before.length - after.length
        if (limit <= 0) return setError('输入已达 4000 字，请先删减内容。')
        let transcript = ''
        try {
          const recognition = new Recognition()
          engine.current = recognition
          recognition.lang = 'zh-CN'
          recognition.continuous = true
          recognition.interimResults = true
          recognition.onresult = event => {
            if (engine.current !== recognition) return
            let final = '', interim = ''
            for (const result of Array.from(event.results)) {
              if (result.isFinal) final += result[0].transcript
              else interim += result[0].transcript
            }
            if (event.results.length) transcript = final + interim
            setPreview(transcript.slice(0, limit))
            if (transcript.length >= limit) {
              setError('语音输入已达 4000 字上限，请检查内容。')
              recognition.stop()
            }
          }
          recognition.onerror = event => {
            if (engine.current !== recognition) return
            const errors = {
              'not-allowed': '请在浏览器中允许使用麦克风。',
              'audio-capture': '未找到可用的麦克风。',
              'no-speech': '未检测到语音，请重试。',
              network: '语音识别服务连接失败，请检查网络或按 Win + H 听写。',
            }
            setError(errors[event.error] || '语音识别不可用，请重试或按 Win + H 听写。')
          }
          recognition.onend = () => {
            if (engine.current !== recognition) return
            engine.current = null
            setListening(false)
            setPreview('')
            if (transcript) {
              const inserted = transcript.slice(0, limit)
              setDraft(before + inserted + after)
              const caret = before.length + inserted.length
              requestAnimationFrame(() => {
                if (!input.current) return
                input.current.focus()
                input.current.setSelectionRange(caret, caret)
              })
            } else {
              input.current?.focus()
            }
          }
          recognition.start()
          setListening(true)
        } catch {
          engine.current = null
          setError('无法启动语音识别，请检查麦克风权限。')
        }
      }
      return { listening, preview, toggle }
    }

    function encodeChatFile(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve({ name: file.name, dataBase64: reader.result.split(',')[1] })
        reader.onerror = () => reject(Error('无法读取文件：' + file.name))
        reader.readAsDataURL(file)
      })
    }

    function ApprovalPrompt({ approval, submit }) {
      const [waiting, setWaiting] = useState(false)
      async function decide(allow) {
        setWaiting(true)
        try { await submit(allow) } catch { setWaiting(false) }
      }
      return h('section', { className: 'chat-approval', role: 'dialog', 'aria-label': approval.title, 'aria-live': 'polite' },
        h('strong', null, approval.title),
        h('pre', null, approval.details),
        h('div', { className: 'bf-row' },
          h(Button, { disabled: waiting, onClick: () => decide(false) }, '拒绝'),
          h(Button, { disabled: waiting, variant: 'primary', onClick: () => decide(true) }, '批准')))
    }

    function ReviewStats({ added, deleted, binary }) {
      if (binary) return h('span', { className: 'bf-muted' }, '二进制')
      return h('span', { className: 'review-stats' },
        h('span', { className: 'bf-file-add' }, '+' + added),
        h('span', { className: 'bf-file-del' }, '−' + deleted))
    }

    function ReviewFileName({ file }) {
      const slash = file.path.lastIndexOf('/')
      return h(React.Fragment, null,
        chatIcon('M6 3h8l5 5v13H6zM14 3v6h5M9 13h7M9 17h5'),
        h('span', { className: 'review-name' }, file.path.slice(slash + 1)),
        slash > 0 && h('span', { className: 'review-path' }, file.path.slice(0, slash)),
        h(ReviewStats, file))
    }

    // Exclude build artifacts (such as bin/*.dll and obj/*) from review display.
    // Keep actual edits to source/config files and files explicitly declared in the repair report.
    function isBuildOutput(file) {
      if (file.declared) return false
      if (/(^|\/)obj\//i.test(file.path)) return true
      if (/(^|\/)bin\//i.test(file.path)) {
        if (/\.(dll|pdb|exe|cache|obj|ilk|exp|lib|winmd|pri|nupkg|snupkg|deps\.json|runtimeconfig\.json|vshost\.exe|vshost\.exe\.manifest)$/i.test(file.path)) {
          return true
        }
        if (file.untracked && (/(^|\/)bin\/(Debug|Release)\//i.test(file.path) || /(^|\/)运行目录\((Debug|Release)\)\/.*\/bin\//i.test(file.path))) {
          return true
        }
      }
      return false
    }

    function ChangeSummary({ changes, openReview }) {
      const [expanded, setExpanded] = useState(true)
      const totals = changes.reduce((sum, file) => ({
        added: sum.added + file.added, deleted: sum.deleted + file.deleted,
      }), { added: 0, deleted: 0 })
      return h('div', { className: 'change-summary' },
        h('div', { className: 'change-heading' },
          h('button', { type: 'button', 'aria-expanded': expanded, onClick: () => setExpanded(!expanded) },
            changes.length + ' 个文件已更改', h(ReviewStats, totals), chatIcon('M6 9l6 6 6-6')),
          h('button', { type: 'button', className: 'bf-btn', onClick: () => openReview('') },
            chatIcon('M8 3h12v14H8zM4 7v14h12M11 8h6M11 12h4'), 'Review')),
        expanded && changes.map(file => h('button', {
          type: 'button', key: file.path, className: 'review-file', title: '双击查看改动 · ' + file.path,
          onDoubleClick: () => openReview(file.path),
          onClick: e => {
            if (!e.detail || e.nativeEvent.pointerType === 'touch') openReview(file.path)
          },
        }, h(ReviewFileName, { file }))))
    }

    const chatCommands = [
      ['/init', '创建项目说明 AGENTS.md'],
      ['/plan', '制定实施计划，不改文件'],
      ['/review', '审查代码改动，不改文件'],
      ['/mention', '引用项目文件或目录'],
    ]

    function useChatSuggestions(input, draft, setDraft, disabled, sessionId, cwd, bug) {
      const [caret, setCaret] = useState(-1)
      const [index, setIndex] = useState(0)
      const [result, setResult] = useState(null)
      const menu = useRef(null)
      const pendingCaret = useRef(null)
      const before = disabled || caret < 0 ? '' : draft.slice(0, caret)
      const command = before.match(/^\s*(\/[a-z]*)$/i)?.[1]
      const mention = before.match(/(?:^|[^\w@])@("[^"\n]*|[^\s@"\n]*)$/)?.[1]
      const query = mention?.replace(/^"/, '')
      const { key, conversationId } = bug
      useEffect(() => {
        setIndex(0)
        setResult(null)
        if (query === undefined) return
        const controller = new AbortController()
        const { signal } = controller
        const timer = setTimeout(async () => {
          try {
            const params = queryString({ sessionId, cwd, key, conversationId, q: query })
            const response = await localFetch(API.mentions + '?' + params, { signal })
            const data = await response.json().catch(() => null)
            if (response.status === 404 && !data) throw Error('项目服务版本过旧，请等待任务结束后重新打开项目。')
            if (!response.ok || !data?.ok || !Array.isArray(data.paths)) {
              throw Error(data?.error || '无法读取本地文件列表，请重新打开项目。')
            }
            if (!signal.aborted) setResult({ query, items: data.paths.map(name => [name, name.endsWith('/') ? '目录' : '文件']) })
          } catch (error) {
            if (!signal.aborted) setResult({ query, error: error.message })
          }
        }, 120)
        return () => { clearTimeout(timer); controller.abort() }
      }, [query, command, sessionId, cwd, key, conversationId])
      const items = command ? chatCommands.filter(([name]) => name.startsWith(command.toLowerCase()))
        : result?.query === query ? result?.items || [] : []
      const open = !!items.length || query !== undefined
      const current = index < items.length ? index : 0
      React.useLayoutEffect(() => {
        if (pendingCaret.current !== null) {
          const pos = pendingCaret.current
          pendingCaret.current = null
          input.current.setSelectionRange(pos, pos)
        }
      }, [draft])
      useEffect(() => {
        menu.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
      }, [current, result, command])

      function choose([name], browse = false) {
        const start = caret - (command ? command.length : mention.length + 1)
        const directory = browse && name.endsWith('/')
        const quote = /[\s"]/.test(name)
        const path = quote ? JSON.stringify(name) : name
        const insert = command ? (name === '/mention' ? '@' : name + ' ')
          : '@' + (directory ? (quote ? path.slice(0, -1) : path) : path + ' ')
        const next = draft.slice(0, start) + insert + draft.slice(caret)
        if (next.length > input.current.maxLength) return
        pendingCaret.current = start + insert.length
        setCaret(pendingCaret.current)
        setDraft(next)
      }
      function track(event) {
        const field = event.currentTarget
        setCaret(field.selectionStart === field.selectionEnd ? field.selectionStart : -1)
      }
      function onKeyDown(e) {
        if (!open || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
        if (e.key === 'Escape') setCaret(-1)
        else if (!items.length) return
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          setIndex((current + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
        } else if (e.key === 'Enter' || e.key === 'Tab') choose(items[current], e.key === 'Tab')
        else return
        e.preventDefault()
        e.stopPropagation()
      }
      const popup = open && h('div', { className: 'chat-suggestions', ref: menu, onMouseDown: e => e.preventDefault() },
        h('small', null, command ? '快捷命令 · 回车选择' : '项目引用 · 回车引用 · Tab 展开目录'),
        items.length ? h('div', { role: 'listbox', id: 'chat-options', 'aria-label': command ? '快捷命令' : '项目引用' },
          items.map(([name, hint], i) => h('button', {
            type: 'button', tabIndex: -1, role: 'option', id: 'chat-option-' + i, key: name,
            'aria-selected': i === current, title: name, onClick: () => choose(items[i]),
          }, h('span', null, name), h('small', null, hint))))
          : h('small', { role: 'status' }, result?.query !== query ? '正在搜索…' : result.error || '未找到匹配的文件或目录'))
      return { popup, track, onKeyDown, close: () => setCaret(-1),
        attrs: items.length ? { 'aria-controls': 'chat-options', 'aria-activedescendant': 'chat-option-' + current, 'aria-autocomplete': 'list' } : {} }
    }

    function ContextRing({ usage, t }) {
      const { usedTokens, maxTokens, compactions } = usage ?? {}
      const percent = usedTokens != null && maxTokens > 0 ? Math.min(100, Math.round(usedTokens * 100 / maxTokens)) : null
      function tokens(value) {
        if (value == null) return t('chat.unknown')
        if (value >= 1000000) return Number((value / 1000000).toFixed(2)) + 'M'
        if (value >= 1000) return Number((value / 1000).toFixed(1)) + 'k'
        return String(value)
      }
      const lines = [t('chat.context')]
      if (percent != null) lines.push(text(t, 'chat.percent', { used: percent, remaining: 100 - percent }))
      if (usedTokens == null && !maxTokens) lines.push(t('chat.unavailable'))
      else lines.push(text(t, 'chat.tokens', { used: tokens(usedTokens), max: tokens(maxTokens) }))
      if (compactions) lines.push(text(t, 'chat.compactions', { count: compactions }))
      const circle = { cx: 10, cy: 10, r: 7, fill: 'none', strokeWidth: 2.6, pathLength: 100 }
      return h('span', { className: 'chat-context', tabIndex: 0, role: 'img', 'aria-label': lines.join(' ') },
        h('svg', { width: 17, height: 17, viewBox: '0 0 20 20', 'aria-hidden': true },
          h('circle', { ...circle, stroke: '#d6d8dc', strokeDasharray: percent == null ? '10 5' : undefined }),
          percent > 0 && h('circle', { ...circle, stroke: 'currentColor', strokeDasharray: percent + ' 100', transform: 'rotate(-90 10 10)' })),
        h('span', { className: 'chat-context-tip', role: 'tooltip' }, lines.map((line, i) => h('span', { key: i }, line))))
    }

    function ConversationPage({ bug, settings, ready, sessionId, cwd, t, onBack, load, call, postAction }) {
      const showComposerOptions = !web
      const list = useRef(null)
      const input = useRef(null)
      const follow = useRef(true)
      const cursor = useRef('')
      const [conversation, setConversation] = useState(null)
      const [groupOpen, setGroupOpen] = useState({})
      const [stepOpen, setStepOpen] = useState({})
      // Mount the review on first use, then keep scroll and folded files across toggles.
      const [reviewOpen, setReviewOpen] = useState(null)
      const [reviewTarget, setReviewTarget] = useState(null)
      const [draft, setDraft] = useState('')
      const delivery = useRef(null)
      const [sending, setSending] = useState(false)
      const [completing, setCompleting] = useState(false)
      const [readError, setReadError] = useState('')
      const [sendError, setSendError] = useState('')
      const picker = useRef(null)
      const [files, setFiles] = useState([])
      const [pending, setPending] = useState(null)
      const [saving, setSaving] = useState(false)
      const native = !!bug.native
      const { catalog, refresh } = useModelCatalog(native || nativeView)
      const models = catalog?.models ?? []
      const current = { ...catalog?.defaults, ...conversation?.threadSettings, ...pending }
      const model = current.model || catalog?.defaultModel || ''
      const selected = models.find(item => item.id === model)
      const missing = showComposerOptions && model && catalog?.ok && !selected
      const reasoning = reasoningFor(catalog, model, current.effort)
      const tier = current.serviceTier || 'default'
      const access = current.access
      const permissions = accessChoices.filter(choice => !catalog?.accessOptions || catalog.accessOptions.includes(choice.id))
      const preferences = settings.threadBacked ? catalog?.desktop ?? {} : settings
      const expanded = !preferences.conversationDetailMode || preferences.conversationDetailMode.startsWith('STEPS')
      function choose(patch) {
        setPending(prev => ({ ...prev, ...patch }))
        setSendError('')
      }
      function changeModel(id) {
        const next = reasoningFor(catalog, id, reasoning.current)
        choose({ model: id, effort: next.override || next.preferred || '',
          serviceTier: next.tiers.some(item => item.id === tier) ? tier : 'default' })
      }
      const voice = useDictation(input, setDraft, setSendError)
      const suggestions = useChatSuggestions(input, draft, setDraft, sending || voice.listening, sessionId, cwd, bug)
      const { key, conversationId } = bug
      const mode = conversation?.mode
      const status = conversation?.queued ? 'queued' : conversation?.status ?? bug.fix.status
      const active = status === 'running' || status === 'preparing'
      const threadId = conversation?.threadId
      const locked = conversation?.desktopLocked && mode === 'continue'
      const stopping = active && !!conversation?.turnId && !conversation.external
      useEffect(() => {
        if (!pending || !threadId || saving || sending || conversation?.external || locked) return
        const timer = setTimeout(async () => {
          setSaving(true)
          try {
            await postJson(sessionId, cwd, API.threadSettings, {
              key, conversationId, threadId, access: pending.access, serviceTier: pending.serviceTier,
              codexModel: model, codexReasoningEffort: reasoning.adjustable ? reasoning.current : '',
            })
            setConversation(prev => prev && ({ ...prev, threadSettings: { ...prev.threadSettings, ...pending } }))
          } catch (error) { setSendError(error.message) }
          finally {
            setPending(value => value === pending ? null : value)
            setSaving(false)
          }
        }, 220)
        return () => clearTimeout(timer)
      }, [pending, threadId, key, conversationId, model, reasoning.current, saving, sending, conversation?.external, locked])
      const changes = useMemo(() => {
        // The log and the project poll independently. Wait for the final file revision.
        if (active || status !== bug.fix.status || !Array.isArray(bug.fix.files)) return []
        // Keep tracked edits ahead of untracked build output.
        return bug.fix.files.filter(file => !file.preExisting && !isBuildOutput(file))
          .sort((a, b) => Number(a.untracked) - Number(b.untracked))
      }, [active, status, bug.fix.status, bug.fix.files])
      const revision = bug.fix.baseSha + ':' + bug.fix.commitSha + ':' + bug.fix.endedAt
      function openReview(path) {
        if (voice.listening) voice.toggle()
        setReviewTarget({ path, revision })
        setReviewOpen(true)
      }

      useEffect(() => {
        input.current?.focus()
      }, [])

      useEffect(() => {
        setGroupOpen({})
        setStepOpen({})
      }, [key, conversationId])

      useEffect(() => {
        if (sending || saving) return
        const controller = new AbortController()
        const { signal } = controller
        let timer, polling = false, refreshingState = false
        async function poll(wait = false) {
          if (polling || signal.aborted) return
          clearTimeout(timer)
          polling = true
          try {
            const query = queryString({ sessionId, cwd, key, conversationId, cursor: cursor.current, wait: wait ? '1' : undefined })
            const response = await localFetch(API.conversation + '?' + query, { signal })
            const data = await response.json()
            if (signal.aborted) return
            if (data.code === 'unknown-bug') {
              // Another tab may have reset or deleted this conversation.
              onBack()
              await load()
              return
            }
            if (!response.ok || !data.ok) throw Error(data.error || '对话加载失败')
            // load() replaces the previous state request. Fast thread updates
            // must not repeatedly cancel the refresh that supplies review files.
            if (!data.external && !refreshingState &&
                (data.status !== bug.fix.status || data.endedAt && data.endedAt !== bug.fix.endedAt)) {
              refreshingState = true
              void load().finally(() => { refreshingState = false })
            }
            cursor.current = data.version
            setReadError('')
            setConversation(prev => {
              if (prev?.version === data.version && prev.mode === data.mode && prev.status === data.status &&
                  JSON.stringify(prev.approval) === JSON.stringify(data.approval) && prev.turnId === data.turnId && prev.external === data.external &&
                  JSON.stringify(prev.clientApproval) === JSON.stringify(data.clientApproval) &&
                  prev.desktopLocked === data.desktopLocked && prev.sandboxFailure === data.sandboxFailure &&
                  prev.liveDiff === data.liveDiff && prev.pendingClientMessage === data.pendingClientMessage &&
                  JSON.stringify(prev.threadSettings) === JSON.stringify(data.threadSettings) &&
                  JSON.stringify(prev.contextUsage) === JSON.stringify(data.contextUsage) &&
                  prev.followUps?.length === data.followUps?.length &&
                  !data.followUps?.some((item, i) => item.id !== prev.followUps[i].id) &&
                  prev.baseBranch === data.baseBranch && prev.landed === data.landed && prev.branch === data.branch && prev.error === data.error && prev.threadId === data.threadId && prev.runningTool === data.runningTool) return prev
              const messages = Number.isInteger(data.replaceFrom)
                ? [...(prev?.messages ?? []).slice(0, data.replaceFrom), ...data.messages]
                : data.append
                ? mergeConversationMessages(prev?.messages ?? [], data.messages)
                : (data.messages ?? prev?.messages ?? []).filter(item => item?.role !== 'step-update')
              return { ...data, messages }
            })
            if (settings.threadBacked && data.threadId && data.version?.startsWith(data.threadId + '-')) {
              polling = false
              timer = setTimeout(() => poll(true), 60)
              return
            }
          } catch (error) {
            if (!signal.aborted) setReadError(error.message)
          }
          polling = false
          if (!signal.aborted) timer = setTimeout(poll, active ? 350 : 1500)
        }
        const focus = () => { if (!document.hidden) void poll() }
        window.addEventListener('focus', focus)
        document.addEventListener('visibilitychange', focus)
        void poll()
        return () => {
          controller.abort()
          clearTimeout(timer)
          window.removeEventListener('focus', focus)
          document.removeEventListener('visibilitychange', focus)
        }
      }, [key, conversationId, cwd, sessionId, sending, saving, active, bug.fix.status, bug.fix.endedAt, load, settings.threadBacked])

      const timeline = useMemo(() => groupTimelineEntries(conversation?.messages, active), [conversation?.messages, active])
      const hasRunningStep = timeline.some(entry => entry.type === 'step-group' && entry.running)

      React.useLayoutEffect(() => {
        if (follow.current) list.current.scrollTop = list.current.scrollHeight
      }, [conversation?.version, conversation?.runningTool, active, changes.length, revision, reviewOpen])

      function addFiles(incoming) {
        if (sending || !incoming.length) return
        const next = [...files, ...incoming]
        if (next.length + (bug.fix.attachments?.length ?? 0) > 12) return setSendError('每个缺陷最多可添加 12 个附件。')
        if (next.some(file => !file.size)) return setSendError('不能添加空文件。')
        if (next.reduce((sum, file) => sum + file.size, 0) > 20 * 1024 * 1024) return setSendError('单次附件合计不能超过 20 MiB。')
        setFiles(next)
        setSendError('')
      }
      const approval = !conversation?.external && conversation?.approval?.id ? conversation.approval : null
      const clientApproval = conversation?.external && (conversation.clientApproval ?? conversation.approval)
      async function decide(allow) {
        setSendError('')
        try {
          await postAction(API.approval, { key, conversationId, id: approval.id, allow })
        } catch (error) {
          setSendError(error.message)
          throw error
        }
      }
      const followUpMode = preferences.followUpMode === 'steer' ? 'steer' : 'queue'
      const opposite = followUpMode === 'queue' ? 'steer' : 'queue'
      const followUpHint = text(t, 'chat.followUpHint', { mode: t('chat.' + followUpMode), opposite: t('chat.' + opposite) })
      async function manageFollowUp(id, action) {
        setSending(true)
        setSendError('')
        try {
          await postAction(API.followUp, { key, conversationId, id, action })
        } catch (error) {
          setSendError(error.message)
        } finally {
          setSending(false)
        }
      }
      async function interrupt() {
        setSending(true)
        try {
          await postAction(API.interrupt, { key, conversationId, turnId: conversation.turnId })
        } catch (error) { setSendError(error.message) }
        finally { setSending(false) }
      }
      const canSend = !locked && !saving && !sending && !readError && !missing && !voice.listening && ready &&
        ['start', 'continue', 'steer'].includes(mode) && (draft.trim() !== '' || files.length > 0)
      async function send(override = false) {
        if (!canSend) return
        const action = mode === 'steer' ? (override ? opposite : followUpMode) : mode
        setSending(true)
        setSendError('')
        try {
          // Retain the ID across a failed HTTP response for the same draft.
          let requestId
          if (settings.threadBacked && action !== 'steer' && action !== 'queue') {
            const previous = delivery.current
            if (!previous || previous.conversationId !== conversationId || previous.draft !== draft || previous.files !== files) {
              delivery.current = { conversationId, draft, files, id: crypto.randomUUID() }
            }
            requestId = delivery.current.id
          }
          const uploads = await Promise.all(files.map(encodeChatFile))
          await postAction(API.message, {
            key, conversationId, requestId, text: draft, mode: action, files: uploads,
            ...(showComposerOptions && {
              access: pending?.access,
              codexModel: model, serviceTier: selected?.serviceTiers?.length ? tier : undefined,
              // A resumed thread can retain the last turn's override. Send the displayed
              // default too when the catalog confirms it is adjustable.
              codexReasoningEffort: catalog?.ok ? (reasoning.adjustable ? reasoning.current : '') : undefined,
            }),
          })
          delivery.current = null
          follow.current = true
          setPending(null)
          setFiles([])
          setDraft('')
        } catch (error) {
          setSendError(error.message)
        } finally {
          setSending(false)
          input.current?.focus()
        }
      }
      const hint = clientApproval ? '审批在客户端处理，结果会自动同步到这里。'
        : conversation?.external ? conversation.error : !ready ? t('settings.required')
        : mode === 'steer' ? followUpHint
        : status === 'queued' ? '已加入自动修复队列，空出并行名额后会自动开始。'
        : mode === 'busy' ? '任务处理中，关闭窗口后仍会继续。'
        : mode === 'conflict' ? '请先处理或中止当前合并冲突。'
        : mode === 'applied' ? '请先合并到基线或撤回该修复，再继续修改。'
        : settings.autoApply ? 'AI 在独立工作区修改代码，自动应用到本地基线分支 ' + settings.baseBranch + '，不推送。'
        : '确认后将修复应用到本地基线分支 ' + settings.baseBranch + '，不推送。'
      const canCompleteManual = !native && mode && mode !== 'busy' && !active && !sending && !completing && !approval &&
        !['applied', 'merged', 'resolved', 'conflict', 'queued'].includes(status) &&
        (Boolean(bug.fix.worktree) || status !== 'idle')
      async function completeManualFix() {
        if (!canCompleteManual) return
        setCompleting(true)
        setSendError('')
        try {
          const result = await call(API.markFixed, { key })
          const fix = result?.state?.bugs.find(item => item.key === key)?.fix
          if (fix) setConversation(prev => prev && {
            ...prev, status: fix.status, mode: 'start', baseBranch: fix.baseBranch,
            branch: fix.branch, landed: fix.appliedCommitSha, error: fix.error,
          })
        } finally {
          setCompleting(false)
        }
      }
      const reviewLabel = reviewOpen ? '收起复核面板' : '展开复核面板'
      return h('section', { className: 'bf-chat' + (reviewOpen ? ' reviewing' : ''), 'aria-labelledby': 'chat-heading' },
        h('header', null,
          h('button', { type: 'button', className: 'chat-back', onClick: onBack },
            chatIcon('M20 12H4m7-7-7 7 7 7'), '返回缺陷列表'),
          h('div', { className: 'chat-title' },
            h('div', { className: 'bf-row' },
              h('h2', { id: 'chat-heading' }, native ? '修复记录' : '对话详情', bug.id && '  #' + bug.id),
              h(StatusBadge, { status, t }),
              active && conversation && h('span', { className: 'chat-owner' },
                native ? 'ChatGPT 执行' : conversation.external ? '客户端执行' : '对话详情执行', (approval || clientApproval) && (clientApproval?.inferred ? ' · 请查看审批' : ' · 待审批'))),
            h('div', { title: bug.title }, bug.title),
            (conversation?.branch || conversation?.landed) && h('div', { title: conversation.landed || '任务分支 ' + conversation.branch },
              status === 'merged' && conversation.landed
                ? conversation.baseBranch + ' · 本地提交 ' + conversation.landed.slice(0, 8)
                : '任务分支 ' + conversation.branch)),
          canCompleteManual && h(Button, {
            variant: 'soft',
            disabled: completing,
            title: t('action.mergeHint'),
            onClick: completeManualFix,
          }, completing ? '提交合入中…' : '手动修复完成'),
          conversation?.threadId && h('a', { className: 'bf-btn chat-client-link',
            href: 'codex://threads/' + encodeURIComponent(conversation.threadId) }, '在 Codex 中打开'),
          h('button', { type: 'button', className: 'review-toggle', title: reviewLabel,
            'aria-label': reviewLabel, 'aria-expanded': !!reviewOpen, 'aria-controls': 'chat-review',
            onClick: () => { if (voice.listening) voice.toggle(); setReviewOpen(!reviewOpen) } },
            chatIcon('M3 4h18v16H3zM15 4v16M17 5v14M19 5v14'))),
        h('div', { className: 'chat-log', ref: list, role: 'log', 'aria-label': '会话记录',
          onScroll: e => {
            const el = e.currentTarget
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 50
          } },
          !conversation && h('div', { className: 'chat-empty' }, readError ? '连接中断，正在自动重试…' : '正在读取对话…'),
          !native && timeline.length === 0 && conversation && !active && !changes.length && h('div', { className: 'chat-empty' }, '告诉 AI 要修改什么，也可以先提问。'),
          timeline.map(entry => entry.type === 'step-group'
            ? h(ExecutionStepGroup, {
              key: entry.groupKey,
              group: entry,
              expanded: groupOpen[entry.groupKey] ?? expanded,
              onToggleGroup: () => setGroupOpen(prev => ({ ...prev, [entry.groupKey]: !(prev[entry.groupKey] ?? true) })),
              stepOpen,
              onToggleStep: id => setStepOpen(prev => ({ ...prev, [id]: !prev[id] })),
            })
            : h('div', { key: entry.key, className: 'chat-message chat-' + entry.role,
              'aria-label': entry.role === 'user' ? '我' : entry.role === 'error' ? '调用失败' : 'AI' }, entry.text)),
          changes.length > 0 && h(ChangeSummary, { key: revision, changes, openReview }),
          conversation && active && !readError && !approval && !clientApproval && !hasRunningStep && h(ConversationActivity, {
            command: conversation.runningTool, preparing: status === 'preparing',
          })),
        native ? h('div', { className: 'chat-composer' },
          h('div', { className: 'chat-hint' }, '这里显示原生会话回报的进度和结果。请在 ChatGPT 中继续对话、审批或停止任务。'))
          : h('div', { className: 'chat-composer' },
          approval && h(ApprovalPrompt, { key: approval.id, approval, submit: decide }),
          clientApproval && h('div', { className: 'chat-client-status', role: 'status' },
            h('span', null, clientApproval.title, clientApproval.details && ' · ' + clientApproval.details),
            h('a', { href: 'codex://threads/' + encodeURIComponent(threadId) }, '在 Codex 中查看并审批')),
          conversation?.sandboxFailure && h('div', { className: 'chat-sandbox-error', role: 'alert' },
            'Windows 沙箱未能启动命令（CreateProcessWithLogonW）。',
            conversation.external ? '本轮结束后，可在这里继续执行。' : '请检查沙箱配置后重试。'),
          locked && h('div', { className: 'chat-binding' }, '原会话仍被 Codex 占用。可继续编辑草稿，释放后请手动发送。'),
          (sendError || readError || (['pending', 'failed', 'stopped'].includes(status) && conversation?.error &&
            conversation.messages?.at(-1)?.text !== conversation.error)) &&
            h('div', { role: 'alert', className: 'bf-field-error' }, sendError || readError || conversation.error),
          missing && h('div', { role: 'alert', className: 'bf-field-error' }, '已选模型不在修复模型列表中，请重新选择。'),
          conversation?.pendingClientMessage && h('div', { className: 'chat-queue', 'aria-live': 'polite' },
            h('div', null, h('small', null, '客户端排队中'), h('span', null, conversation.pendingClientMessage))),
          conversation?.followUps?.length > 0 && h('div', { className: 'chat-queue', 'aria-live': 'polite' },
            conversation.followUps.map(item => h('div', { key: item.id },
              h('small', null, t('status.queued')),
              h('span', { title: item.text }, item.text),
              h('button', { type: 'button', disabled: sending || mode !== 'steer', onClick: () => manageFollowUp(item.id, 'steer') },
                chatIcon('M9 7l-5 5 5 5M4 12h11a5 5 0 0 0 5-5V4'), t('chat.steer')),
              h('button', { type: 'button', disabled: sending, 'aria-label': t('chat.cancelQueue'), title: t('chat.cancelQueue'),
                onClick: () => manageFollowUp(item.id, 'cancel') }, chatIcon('M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7'))))),
          h('footer', {
            onDragOver: e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() },
            onDrop: e => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files) } },
            onPaste: e => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files) } },
          },
          files.length > 0 && h('div', { className: 'chat-files' }, files.map((file, i) =>
            h('span', { key: i }, h('span', { title: file.name }, file.name),
              h('button', { type: 'button', disabled: sending, 'aria-label': '移除 ' + file.name,
                onClick: () => { setFiles(files.filter((_, index) => index !== i)); setSendError('') } }, '×')))),
          h('textarea', { ref: input, className: 'bf-textarea', rows: 2, maxLength: 4000, readOnly: sending || voice.listening,
            'aria-label': '发送给 AI 的消息', placeholder: '随心输入，@ 引用文件或目录，/ 选择命令', title: mode === 'steer' ? followUpHint : 'Ctrl + Enter 发送', value: draft,
            ...suggestions.attrs, onSelect: suggestions.track, onClick: suggestions.track, onBlur: suggestions.close,
            onChange: e => { setDraft(e.target.value); suggestions.track(e) },
            onKeyDown: e => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              suggestions.onKeyDown(e)
              if (!e.defaultPrevented && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send(e.ctrlKey || e.metaKey)
              }
            } }),
          suggestions.popup,
          h('div', { className: 'chat-controls' },
            h('input', { ref: picker, type: 'file', multiple: true, hidden: true, disabled: sending,
              onChange: e => { addFiles(e.target.files); e.target.value = '' } }),
            h('button', { type: 'button', className: 'chat-icon', 'aria-label': '添加文件', disabled: sending,
              title: '添加文件（单次合计最多 20 MiB）', onClick: () => picker.current.click() }, chatIcon('M12 4v16M4 12h16')),
            showComposerOptions && h(ComposerMenu, { kind: 'access', label: '访问权限', title: '如何批准 Codex 操作？',
              caption: accessChoices.find(item => item.id === access)?.name || '客户端权限',
              choices: permissions, value: access, onChange: access => choose({ access }),
              disabled: sending || conversation?.external || !permissions.length }),
            h('span', { className: 'chat-spacer' }),
            showComposerOptions && preferences.showContextUsage !== false && h(ContextRing, { usage: conversation?.contextUsage, t }),
            showComposerOptions && h(ComposerMenu, { kind: 'model', label: '缺陷修复模型', title: '选择修复模型',
              caption: compactModelName(selected?.name || model || '模型'),
              choices: models.map(item => ({ ...item, hint: item.description })),
              value: model, onChange: changeModel, disabled: sending || conversation?.external, reasoning,
              onEffort: effort => choose({ effort }), tier, onTier: serviceTier => choose({ serviceTier }) },
              catalog?.error && h('small', null, catalog.error),
              h('button', { type: 'button', 'aria-disabled': !catalog, onClick: catalog ? refresh : undefined },
                catalog ? '刷新模型' : '加载中…')),
            showComposerOptions && h('button', { type: 'button', className: 'chat-icon chat-mic', disabled: sending, 'aria-pressed': voice.listening,
              'aria-label': voice.listening ? '停止语音识别' : '语音识别', onClick: voice.toggle,
              title: voice.listening ? '停止语音识别' : '语音输入（普通话，浏览器可能使用在线识别服务）' },
              chatIcon(voice.listening ? 'M6 6h12v12H6z' : 'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1M12 18v4')),
            stopping && canSend && h('button', { type: 'button', className: 'chat-icon chat-follow-send',
              title: followUpHint, 'aria-label': t('chat.' + followUpMode), onClick: () => send() }, chatIcon('M12 20V4M5 11l7-7 7 7')),
            h('button', { type: 'button', className: 'chat-icon chat-send',
              disabled: stopping ? sending : !canSend && (sending || !!draft.trim() || files.length > 0 || voice.listening || conversation?.external),
              onClick: stopping ? interrupt : canSend ? () => send() : voice.toggle,
              'aria-label': stopping ? '停止' : sending ? '发送中' : canSend ? '发送' : '语音输入',
              title: stopping ? '停止当前轮次' : !canSend ? '语音输入' : mode === 'steer' ? followUpHint : '发送 (Enter)' },
              chatIcon(stopping ? 'M6 6h12v12H6z' : canSend ? 'M12 20V4M5 11l7-7 7 7' : 'M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4')))),
          h('div', { className: 'chat-hint', role: 'status' }, voice.listening ? '正在聆听… ' + voice.preview : hint)),
        h('aside', { id: 'chat-review', hidden: !reviewOpen, 'aria-label': '代码复核' },
          reviewOpen !== null && (changes.length ? h(ReviewPanel, { key: revision, changes, sessionId, cwd, bugKey: key, t,
            target: reviewTarget?.revision === revision ? reviewTarget : null })
            : h('div', { className: 'chat-empty' }, active ? '修复完成后可在此复核改动。' : '暂无可复核的文件改动。'))))
    }

    /**
     * One defect block: status, actions, summary, changed files, details.
     * @param {object} props - block facts.
     * @returns {object} element.
     */
    function NativeRequest({ project, bugs }) {
      const [copied, setCopied] = useState(false)
      const [fallback, setFallback] = useState('')
      const single = bugs.length === 1
      const request = '请使用 Git 缺陷修复台插件，在 ChatGPT 原生会话中' +
        (single ? (bugs[0].native === 'bound' ? '继续修复' : '修复') : '为每个缺陷分别新建独立会话并修复') +
        '，完成后回报差异和测试结果，等待我审查。项目和缺陷 key 为 ' +
        JSON.stringify({ project, keys: bugs.map(item => item.key) })
      async function copy() {
        try {
          await navigator.clipboard.writeText(request)
          setCopied(true)
          setTimeout(() => setCopied(false), 2500)
        } catch { setFallback(request) }
      }
      return h(React.Fragment, null,
        h(Button, { variant: 'soft', onClick: copy, title: '复制后粘贴到 ChatGPT 会话中发送' },
          copied ? '已复制，请在 ChatGPT 发送' : single ? '复制修复请求' : '复制批量请求（' + bugs.length + '）'),
        fallback && h('textarea', { className: 'bf-textarea', readOnly: true, value: fallback, onFocus: e => e.target.select() }))
    }

    function BugBlock({ bug, onRelease, t, busy, ready, settings, integrationActive, sessionId, cwd, onFix, onStopOne, onRetry, onMerge, onDiscard, onMarkFixed, onDelete, onWithdraw, onContinue, onEditDefect, onConversation, showReply, queued, stopping }) {
      const fix = bug.fix
      const status = queued ? 'queued' : fix.status
      const isHandled = status === 'applied' || status === 'merged' || status === 'discarded' || status === 'resolved'
      const [collapsed, setCollapsed] = useState(() => isHandled)
      const previousStatus = useRef(status)
      useEffect(() => {
        const wasHandled = previousStatus.current === 'applied' || previousStatus.current === 'merged' || previousStatus.current === 'discarded' || previousStatus.current === 'resolved'
        if (!wasHandled && isHandled) setCollapsed(true)
        else if (wasHandled && !isHandled) setCollapsed(false)
        previousStatus.current = status
      }, [status, isHandled])
      const [expanded, setExpanded] = useState(false)
      const [editOpen, setEditOpen] = useState(false)
      const [editTitle, setEditTitle] = useState(bug.title)
      const [editAnalysis, setEditAnalysis] = useState(bug.analysis)
      const [editAddImages, setEditAddImages] = useState([])
      const [editRemoveImages, setEditRemoveImages] = useState([])
      const [editError, setEditError] = useState('')
      const [liveOpen, setLiveOpen] = useState(false)
      const [confirmation, setConfirmation] = useState('')
      const confirmDiscard = confirmation === 'discard'
      const confirmDelete = confirmation === 'delete'
      const confirmRetry = confirmation === 'retry'
      const confirmWithdraw = confirmation === 'withdraw'
      useEffect(() => {
        setConfirmation('')
        setEditOpen(false)
        if (status !== 'running') setLiveOpen(false)
      }, [status])
      const [guidance, setGuidance] = useState('')
      const [guidanceImages, setGuidanceImages] = useState([])
      const [guidanceError, setGuidanceError] = useState('')
      const running = status === 'preparing' || status === 'running'
      const now = useTick(running)
      const meta = STATUS_META[status] ?? STATUS_META.idle
      const id = bug.id !== '' ? `#${bug.id}` : t('bug.noId')
      const native = nativeView || !!bug.native
      const canStart = !native && STARTABLE.has(status) && !busy
      const canEditDefect = (status === 'idle' || status === 'stopped' || status === 'failed') && !busy
      const canApply = (status === 'done' || status === 'pending') && (fix.commitSha || fix.worktree) && !busy
      const canRetry = !native && (status === 'question' || status === 'failed' || status === 'stopped' || status === 'done' || status === 'pending' || status === 'resolved'
        || (status === 'merged' && integrationActive !== true)) && !busy
      const canDiscard = !busy && (['done', 'question', 'failed', 'stopped', 'pending'].includes(status)
        || (STARTABLE.has(status) && fix.hasDiscardedConversation))
      const canMarkFixed = !native && (status === 'idle' || status === 'stopped' || status === 'failed' || status === 'question') && !busy
      const canDelete = !queued && !running && status !== 'applied' && status !== 'conflict' && !busy
      const canWithdraw = status === 'applied' && integrationActive === true && !busy
      const headingId = `bf-bug-${bug.key}-title`
      const verifyOn = (bug.native || settings.verify === true) && (fix.verificationVerdict === 'pass' || fix.verificationVerdict === 'fail' || fix.verification !== '')
      const showApplyHint = status === 'done' && (bug.native || settings.autoApply === false)
      const resultSummary = status === 'done' || status === 'applied' || status === 'merged' ? fix.summary.trim() : ''
      function openConversation(event) {
        event.stopPropagation()
        onConversation(bug.conversationId)
      }
      const chatButton = native
        ? bug.native && h(Button, { onClick: openConversation }, '修复记录')
        : h(Button, { onClick: openConversation }, '对话详情')
      const replyButton = !native && showReply && h(Button, {
        variant: 'primary', onClick: openConversation, title: bug.external ? '查看客户端审批状态' : '打开对话详情处理' + (status === 'question' ? '提问' : '审批'),
      }, chatIcon('M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2zM8 9h8M8 13h5'), bug.external ? '客户端审批' : '待用户回复')
      if (collapsed) {
        return h('article', { className: `bf-bug bf-bug--${meta.tone} bf-bug--compact`, 'data-bug-key': bug.key, 'aria-labelledby': headingId },
          h('div', {
            className: 'bf-row bf-row--between bf-bug-compact-row bf-bug-toggle',
            role: 'button',
            tabIndex: 0,
            'aria-expanded': 'false',
            title: t('action.expand'),
            onClick: () => setCollapsed(false),
            onKeyDown: event => {
              if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault()
                setCollapsed(false)
              }
            },
          },
          h('div', { className: 'bf-bug-compact-main' },
            h('span', { className: 'bf-collapse-icon', 'aria-hidden': 'true' }, '▸'),
            h('span', { className: 'bf-bug-id', title: bug.key }, id),
            h(StatusBadge, { status, t }),
            fix.appliedCommitSha && h('code', { title: fix.appliedCommitSha }, fix.baseBranch + ' · ' + fix.appliedCommitSha.slice(0, 8)),
            replyButton,
            h('span', { id: headingId, className: 'bf-bug-title--compact', title: bug.title }, bug.title),
          ),
          h('div', { className: 'bf-row bf-row--tight bf-bug-actions' },
            chatButton,
            h('span', { className: 'bf-muted bf-collapse-hint' }, t('action.expand')),
          ),
          ),
        )
      }
      return h('article', { className: `bf-bug bf-bug--${meta.tone}`, 'data-bug-key': bug.key, 'aria-labelledby': headingId },
        h('header', {
          className: 'bf-bug-head bf-bug-toggle',
          role: 'button',
          tabIndex: 0,
          'aria-expanded': 'true',
          title: t('action.collapse'),
          onClick: () => setCollapsed(true),
          onKeyDown: event => {
            if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
              event.preventDefault()
              setCollapsed(true)
            }
          },
        },
        h('div', { className: 'bf-bug-titleline' },
          h('span', { className: 'bf-collapse-icon', 'aria-hidden': 'true' }, '▾'),
          h('span', { className: 'bf-bug-id', title: bug.key }, id),
          h(StatusBadge, { status, t }),
          replyButton,
          verifyOn && h(Tag, {
            tone: fix.verificationVerdict === 'fail' ? 'danger' : (fix.verificationVerdict === 'pass' ? 'success' : 'muted'),
          }, bug.native ? ({ pass: '验证通过', fail: '验证失败' }[fix.verificationVerdict] || '待核实')
            : t(fix.verificationVerdict === 'pass' ? 'bug.verificationPass' : (fix.verificationVerdict === 'fail' ? 'bug.verificationFail' : 'bug.verificationNone'))),
          running && h('span', { className: 'bf-muted bf-inline-note' }, text(t, 'bug.elapsed', { time: duration(now - (fix.startedAt || now)) })),
          fix.attempt > 1 && h('span', { className: 'bf-muted bf-inline-note' }, text(t, 'bug.attempt', { count: fix.attempt })),
        ),
        h('div', { className: 'bf-row bf-bug-actions', onClick: event => event.stopPropagation() },
            chatButton,
            nativeView && !running && !queued && (bug.native || (status === 'idle' && !bug.desktopThreadId)) &&
              h(NativeRequest, { project: cwd, bugs: [bug] }),
            nativeView && bug.native === 'bound' && h(Button, { variant: 'ghost', disabled: busy,
              onClick: () => onRelease(bug) }, '解除绑定'),
            !native && running && h(Button, {
              variant: liveOpen ? 'primary' : undefined,
              onClick: () => setLiveOpen(value => !value),
              ariaLabel: `${liveOpen ? t('action.hideLiveView') : t('action.liveView')} ${id}`,
            }, liveOpen ? t('action.hideLiveView') : t('action.liveView')),
            !native && (running || queued) && !bug.external && h(Button, {
              variant: 'danger',
              disabled: busy || stopping,
              onClick: () => onStopOne(bug),
              ariaLabel: `${t(stopping ? 'action.stopping' : 'action.stop')} ${id}`,
            }, t(stopping ? 'action.stopping' : 'action.stop')),
            canStart && h(Button, {
              variant: 'soft',
              disabled: !ready || busy,
              onClick: () => onFix(bug),
              ariaLabel: `${t('action.fix')} ${id}`,
              title: ready ? t('action.fix') : t('setup.title'),
            }, t('action.fix')),
            canEditDefect && h(Button, {
              variant: editOpen ? 'primary' : 'ghost',
              disabled: busy,
              onClick: () => {
                if (!editOpen) {
                  setEditTitle(bug.title)
                  setEditAnalysis(bug.analysis)
                  setEditAddImages([])
                  setEditRemoveImages([])
                }
                setEditOpen(value => !value)
                setEditError('')
              },
              ariaLabel: `${t('action.editDesc')} ${id}`,
            }, t('action.editDesc')),
            canApply && h(Button, {
              onClick: () => onMerge(bug),
              disabled: !ready,
              title: t('action.mergeHint'),
              ariaLabel: `${t('action.merge')} ${id}`,
            }, t('action.merge')),
            canRetry && !confirmRetry && h(Button, {
              variant: 'ghost',
              onClick: () => setConfirmation('retry'),
              ariaLabel: `${t('action.retry')} ${id}`,
            }, t('action.retry')),
            canRetry && confirmRetry && h(Button, {
              variant: 'danger',
              onClick: () => {
                setConfirmation('')
                onRetry(bug)
              },
              title: t('action.retryHintChanges'),
            }, t('action.retryConfirm')),
            canRetry && confirmRetry && h(Button, { variant: 'ghost', onClick: () => setConfirmation('') }, t('action.retryCancel')),
            canDiscard && !confirmDiscard && h(Button, {
              variant: 'ghost',
              onClick: () => setConfirmation('discard'),
              ariaLabel: `${t('action.discard')} ${id}`,
            }, t('action.discard')),
            canDiscard && confirmDiscard && h(Button, {
              variant: 'danger',
              onClick: () => {
                setConfirmation('')
                onDiscard(bug)
              },
              title: t('action.retryHintChanges'),
            }, t('action.confirmDiscard')),
            canDiscard && confirmDiscard && h(Button, { variant: 'ghost', onClick: () => setConfirmation('') }, t('action.cancelDiscard')),
            canMarkFixed && h(Button, {
              variant: 'ghost',
              onClick: () => onMarkFixed(bug),
              title: fix.worktree ? t('action.mergeHint') : undefined,
              ariaLabel: `${t('action.markFixed')} ${id}`,
            }, t('action.markFixed')),
            canDelete && !confirmDelete && h(Button, {
              variant: 'ghost',
              onClick: () => setConfirmation('delete'),
              ariaLabel: `${t('action.delete')} ${id}`,
            }, t('action.delete')),
            canDelete && confirmDelete && h(Button, {
              variant: 'danger',
              onClick: () => {
                setConfirmation('')
                onDelete(bug)
              },
            }, t('action.confirmDelete')),
            canDelete && confirmDelete && h(Button, { variant: 'ghost', onClick: () => setConfirmation('') }, t('action.cancelDelete')),
            canWithdraw && !confirmWithdraw && h(Button, {
              variant: 'ghost',
              title: t('action.withdrawHint'),
              onClick: () => setConfirmation('withdraw'),
              ariaLabel: `${t('action.withdraw')} ${id}`,
            }, t('action.withdraw')),
            canWithdraw && confirmWithdraw && h(Button, {
              variant: 'danger',
              onClick: () => {
                setConfirmation('')
                onWithdraw(bug)
              },
            }, t('action.withdrawConfirm')),
            canWithdraw && confirmWithdraw && h(Button, { variant: 'ghost', onClick: () => setConfirmation('') }, t('action.withdrawCancel')),
          ),
        ),
        (confirmRetry || confirmDiscard || confirmWithdraw) && h('div', { className: 'bf-banner bf-banner--warn', role: 'alert' },
          t(confirmWithdraw ? 'action.withdrawHint' : 'action.retryHintChanges')),
        h('h3', { id: headingId, className: 'bf-bug-title', title: bug.title }, bug.title),
        native && (bug.native || status !== 'idle') && h('div', { className: 'bf-muted' },
          bug.native === 'bound' ? 'ChatGPT 原生会话 · 请在原会话继续' : bug.native ? '工作区已保留，可在新会话接手' : '此任务请在网页端继续'),
        (bug.registeredAt !== '' || fix.baseBranch !== '') && h('div', { className: 'bf-bug-meta' },
          bug.registeredAt !== '' && h('span', null, `${t('bug.registeredAt')} ${bug.registeredAt}`),
          fix.baseBranch !== '' && h('span', null, `${t('bug.baseBranch')} ${fix.baseBranch}`),
          fix.appliedCommitSha && h('code', { title: fix.appliedCommitSha }, fix.appliedCommitSha.slice(0, 8)),
        ),
        (fix.cause || fix.change || fix.summary !== '') && h('div', { className: 'bf-bug-summary' },
          (fix.cause || fix.change)
            ? h('div', { className: 'bf-bug-brief' },
                fix.cause && h('div', { className: 'bf-brief-row' }, h('strong', null, `${t('bug.cause')}：`), h('span', null, fix.cause)),
                (fix.change || fix.summary) && h('div', { className: 'bf-brief-row' }, h('strong', null, `${t('bug.change')}：`), h('span', null, fix.change || fix.summary)),
              )
            : fix.summary,
        ),
        Array.isArray(fix.attachments) && fix.attachments.length > 0 && !editOpen && h('div', { className: 'bf-attachments' },
          fix.attachments.some(isImageAttachment) && h('div', { className: 'bf-thumbs' },
            fix.attachments.filter(isImageAttachment).map((att, idx) => h('a', {
              key: att.path || idx,
              className: 'bf-thumb',
              href: withProject(`${API.attachment}?${queryString({ sessionId, cwd, path: att.path })}`),
              target: '_blank',
              rel: 'noreferrer',
              title: `${t('bug.attachmentOpen')}：${att.name}`,
            },
            h('img', {
              className: 'bf-thumb-img',
              src: withProject(`${API.attachment}?${queryString({ sessionId, cwd, path: att.path })}`),
              alt: att.name,
            }),
            )),
          ),
          fix.attachments.some(att => !isImageAttachment(att)) && h('div', { className: 'bf-files' },
            fix.attachments.filter(att => !isImageAttachment(att)).map((att, idx) => h('a', {
              key: att.path || `file-${idx}`,
              className: 'bf-filechip',
              href: withProject(`${API.attachment}?${queryString({ sessionId, cwd, path: att.path })}`),
              target: '_blank',
              rel: 'noreferrer',
              download: att.name,
              title: `${t('bug.attachmentOpen')}：${att.name}`,
            }, `📎 ${att.name}`)),
          ),
        ),
        canEditDefect && editOpen && h('div', { className: 'bf-detail', role: 'group', 'aria-label': t('action.editDesc') },
          h('label', { className: 'bf-field' },
            h('span', { className: 'bf-field-label' }, t('bug.editTitleLabel')),
            h('input', {
              className: 'bf-search',
              style: { width: '100%', boxSizing: 'border-box' },
              type: 'text',
              value: editTitle,
              disabled: busy,
              onChange: event => {
                setEditTitle(event.target.value)
                setEditError('')
              },
            }),
          ),
          h('label', { className: 'bf-field' },
            h('span', { className: 'bf-field-label' }, t('bug.editAnalysisLabel')),
            h('textarea', {
              className: 'bf-textarea',
              rows: 3,
              value: editAnalysis,
              placeholder: t('bug.appendDescPlaceholder'),
              disabled: busy,
              onPaste: async event => {
                const keptCount = (Array.isArray(fix.attachments) ? fix.attachments.filter(a => !editRemoveImages.includes(a.path)).length : 0) + editAddImages.length
                const added = await readClipboardImages(event, keptCount)
                if (added.length > 0) setEditAddImages(prev => [...prev, ...added])
              },
              onChange: event => {
                setEditAnalysis(event.target.value)
                setEditError('')
              },
            }),
          ),
          ((Array.isArray(fix.attachments) && fix.attachments.some(a => !editRemoveImages.includes(a.path))) || editAddImages.length > 0) && h('div', { className: 'bf-attachments' },
            h('div', { className: 'bf-thumbs' },
              (fix.attachments ?? []).filter(a => !editRemoveImages.includes(a.path)).filter(isImageAttachment).map(att => h('div', { key: att.path, className: 'bf-thumb' },
                h('img', { className: 'bf-thumb-img', src: withProject(`${API.attachment}?${queryString({ sessionId, cwd, path: att.path })}`), alt: att.name }),
                h('button', {
                  type: 'button',
                  className: 'bf-thumb-remove',
                  onClick: () => setEditRemoveImages(prev => [...prev, att.path]),
                }, '×'),
              )),
              editAddImages.map((img, idx) => h('div', { key: `new-${idx}`, className: 'bf-thumb' },
                h('img', { className: 'bf-thumb-img', src: img.previewUrl, alt: img.name }),
                h('button', {
                  type: 'button',
                  className: 'bf-thumb-remove',
                  onClick: () => setEditAddImages(prev => prev.filter((_, i) => i !== idx)),
                }, '×'),
              )),
            ),
            (fix.attachments ?? []).filter(a => !editRemoveImages.includes(a.path)).some(a => !isImageAttachment(a)) && h('div', { className: 'bf-files' },
              (fix.attachments ?? []).filter(a => !editRemoveImages.includes(a.path)).filter(a => !isImageAttachment(a)).map(att => h('span', { key: att.path, className: 'bf-filechip' },
                `📎 ${att.name}`,
                h('button', {
                  type: 'button',
                  className: 'bf-filechip-remove',
                  onClick: () => setEditRemoveImages(prev => [...prev, att.path]),
                }, '×'),
              )),
            ),
          ),
          editError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, editError),
          h('div', { className: 'bf-row' },
            h(Button, {
              variant: 'primary',
              disabled: busy,
              onClick: () => onEditDefect(bug, {
                title: editTitle,
                analysis: editAnalysis,
                addImages: editAddImages.map(img => ({ name: img.name, mime: img.mime, dataBase64: img.dataBase64 })),
                removeImages: editRemoveImages,
              }, setEditError, () => {
                setEditAddImages([])
                setEditRemoveImages([])
                setEditOpen(false)
              }),
            }, t('action.editDescSave')),
            h(Button, {
              variant: 'ghost',
              disabled: busy,
              onClick: () => {
                setEditOpen(false)
                setEditError('')
              },
            }, t('action.cancelDiscard')),
          ),
        ),
        running && liveOpen && h('div', { className: 'bf-detail', role: 'region', 'aria-label': t('bug.liveTitle') },
          h('div', { className: 'bf-row bf-row--between' },
            h('span', { className: 'bf-settings-title' }, t('bug.liveTitle')),
            fix.childSessionId !== '' && h('code', { className: 'bf-code' }, fix.childSessionId),
          ),
          h('div', { className: 'bf-muted' }, status === 'preparing' ? t('bug.livePhasePreparing') : t('bug.livePhaseRunning')),
          h('div', { className: 'bf-guidance', style: { marginTop: '6px' } },
            h('textarea', {
              className: 'bf-textarea',
              rows: 2,
              value: guidance,
              placeholder: t('bug.liveSteerPlaceholder'),
              disabled: busy,
              'aria-label': t('bug.guidanceTitle'),
              onChange: event => {
                setGuidance(event.target.value)
                setGuidanceError('')
              },
            }),
            guidanceError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, guidanceError),
            h('div', { className: 'bf-row' },
              h(Button, {
                variant: 'primary',
                disabled: busy,
                onClick: () => onContinue(bug, guidance, setGuidanceError, () => setGuidance('')),
              }, t('action.steer')),
            ),
          ),
        ),
        native && status === 'question' && h('div', { className: 'bf-question bf-pre' }, fix.detail),
        !native && status === 'question' && h('div', { className: 'bf-question', role: 'group', 'aria-label': t('bug.questionTitle') },
          h('div', { className: 'bf-question-title' }, t('bug.questionTitle')),
          h('div', { className: 'bf-question-body bf-pre' }, fix.detail === '' ? '（AI 没有提供疑问说明）' : fix.detail),
          h('label', { className: 'bf-guidance' },
            h('span', { className: 'bf-field-label' }, t('bug.guidanceTitle')),
            h('textarea', {
              className: 'bf-textarea',
              rows: 3,
              value: guidance,
              placeholder: t('bug.guidancePlaceholder'),
              disabled: busy,
              'aria-label': t('bug.guidanceTitle'),
              onPaste: async event => {
                const existingCount = Array.isArray(fix.attachments) ? fix.attachments.length : 0
                const added = await readClipboardImages(event, existingCount + guidanceImages.length)
                if (added.length > 0) {
                  setGuidanceImages(prev => [...prev, ...added])
                  setGuidanceError('')
                }
              },
              onChange: event => {
                setGuidance(event.target.value)
                setGuidanceError('')
              },
            }),
          ),
          guidanceImages.length > 0 && h('div', { className: 'bf-thumbs' },
            guidanceImages.map((img, idx) => h('div', { key: `g-${idx}`, className: 'bf-thumb' },
              h('img', { className: 'bf-thumb-img', src: img.previewUrl, alt: img.name }),
              h('button', {
                type: 'button',
                className: 'bf-thumb-remove',
                onClick: () => setGuidanceImages(prev => prev.filter((_, i) => i !== idx)),
              }, '×'),
            )),
          ),
          guidanceError !== '' && h('div', { className: 'bf-field-error', role: 'alert' }, guidanceError),
          h('div', { className: 'bf-row bf-row--between' },
            h('div', { className: 'bf-muted' }, t('action.continueHint')),
            h(Button, {
              variant: 'primary',
              disabled: busy,
              onClick: () => onContinue(
                bug,
                guidance,
                guidanceImages.map(img => ({ name: img.name, mime: img.mime, dataBase64: img.dataBase64 })),
                setGuidanceError,
                () => {
                  setGuidance('')
                  setGuidanceImages([])
                },
              ),
            }, t('action.continue')),
          ),
        ),
        (status === 'failed' || status === 'stopped' || status === 'pending' || status === 'conflict') && (fix.error !== '' || fix.detail !== '') && h('div', {
          className: `bf-bug-note bf-bug-note--${meta.tone}`,
        }, fix.error !== '' ? fix.error : fix.detail),
        status === 'conflict' && h('div', { className: 'bf-muted' }, t('merge.title')),
        showApplyHint && h('div', { className: 'bf-muted' }, bug.native ? '请在「修复记录」中审查差异，确认后应用到基线分支。' : t('bug.autoApplyOff')),
        h('button', {
          type: 'button',
          className: 'bf-detail-toggle',
          onClick: () => setExpanded(value => !value),
          'aria-expanded': expanded ? 'true' : 'false',
          'aria-controls': `bf-bug-${bug.key}-detail`,
        }, expanded ? t('action.hideDetail') : t('action.detail')),
        expanded && h('div', { className: 'bf-detail bf-pre', id: `bf-bug-${bug.key}-detail` },
          status === 'idle' ? t('bug.waiting') : running ? t('bug.processing') : resultSummary || t(meta.key),
        ),
      )
    }

    /**
     * The empty/loading state for the view body.
     * @param {{ title: string, detail?: string, cwd?: string, t: Function }} props - state facts.
     * @returns {object} element.
     */
    function EmptyState({ title, detail, cwd, t }) {
      return h('div', { className: 'bf-empty' },
        h('div', { className: 'bf-empty-title' }, title),
        detail !== undefined && detail !== '' && h('div', { className: 'bf-empty-detail' }, detail),
        cwd !== undefined && cwd !== '' && h('div', { className: 'bf-empty-path' }, h('span', { className: 'bf-muted' }, `${t('empty.cwd')}：`), h('code', { className: 'bf-code' }, cwd)),
      )
    }

    function ApplyProgress({ label }) {
      const dialog = useRef(null)
      useEffect(() => {
        const element = dialog.current
        if (label && !element.open) element.showModal()
        if (!label && element.open) element.close()
      }, [label])

      return h('dialog', {
        ref: dialog,
        className: 'bf-apply-dialog bf-loading-card',
        'aria-label': label,
        onCancel: event => event.preventDefault(),
      },
      h('span', { className: 'bf-loading-spinner', 'aria-hidden': true }),
      h('span', { role: 'status' }, label))
    }

    /**
     * Build the conversation View component.
     * @param {(key: string) => string} t - bound translator.
     * @param {object} ctx - plugin context (slots, sidebarRight).
     * @returns {Function} the React component.
     */
    function createView(t, ctx) {
      /**
       * The 「bug修改」 automated fix surface.
       * @param {object} props - slot props.
       * @returns {object} element.
       */
      return function BugFixView({ sessionId, useSessions, initialProjects, onSwitchProject }) {
        const cwd = useSessions(sessions => sessions.byId[sessionId]?.cwd)
        const { snap, busy, applyProgress, notice, actionError, call, postAction, importFile, importSkillFile, load, setActionError, setNotice } = useBugfix(sessionId, cwd, t)
        const [statusFilter, setStatusFilter] = useState('all')
        const [conversationId, setConversationId] = useState(null)
        const [query, setQuery] = useState('')
        const [activeTab, setActiveTab] = useState(() => {
          try {
            const saved = sessionStorage.getItem('git-bugfix:active-tab:v1')
            if (saved) {
              sessionStorage.removeItem('git-bugfix:active-tab:v1')
              if (saved === 'bugfix' || saved === 'skills' || saved === 'settings') return saved
            }
          } catch {}
          return 'bugfix'
        })
        const [projects, setProjects] = useState(() => {
          if (Array.isArray(initialProjects) && initialProjects.length > 0) return initialProjects
          return cwd ? [{ id: '', cwd, name: cwd.split(/[\\/]/).pop() || cwd }] : []
        })
        const [addingProject, setAddingProject] = useState(false)
        const [switchingProject, setSwitchingProject] = useState(false)
        const [importingSkill, setImportingSkill] = useState(false)
        const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
          try { return localStorage.getItem('git-bugfix:sidebar-collapsed:v1') === '1' } catch { return false }
        })
        const toggleSidebar = useCallback(() => {
          setSidebarCollapsed(value => {
            const next = !value
            try { localStorage.setItem('git-bugfix:sidebar-collapsed:v1', next ? '1' : '0') } catch {}
            return next
          })
        }, [])

        const refreshProjects = useCallback(async () => {
          try {
            if (web) {
              const res = await fetch('/projects')
              if (!res.ok) return
              const payload = await res.json()
              const roots = Array.isArray(payload?.roots) ? payload.roots : []
              const items = Array.isArray(payload?.projects)
                ? payload.projects
                : roots.map(item => ({ id: item, cwd: item, name: item.split(/[\\/]/).pop() || item }))
              if (cwd && !items.some(item => item.cwd.toLowerCase() === cwd.toLowerCase())) {
                items.unshift({ id: cwd, cwd, name: cwd.split(/[\\/]/).pop() || cwd })
              }
              setProjects(items)
            } else {
              const res = await fetch('projects')
              if (!res.ok) return
              const payload = await res.json()
              if (Array.isArray(payload?.projects)) setProjects(payload.projects)
            }
          } catch {
            // ignore transient project refresh errors
          }
        }, [cwd])

        useEffect(() => {
          if (!cwd) return
          void refreshProjects()
        }, [cwd, refreshProjects])

        const handleSelectProject = useCallback(async (proj, options = {}) => {
          if (!proj?.cwd || proj.exists === false) return
          const keepTab = options?.keepTab === true
          const isSame = cwd && proj.cwd.toLowerCase() === cwd.toLowerCase()
          if (nativeView && !isSame) {
            setSwitchingProject(true)
            try {
              const response = await fetch('projects/native-open', { method: 'POST', body: JSON.stringify({ id: proj.id }) })
              const result = await response.json()
              if (!response.ok || !result.href) throw Error(result.error || '无法切换原生项目')
              location.assign(result.href)
            } catch (error) {
              setSwitchingProject(false)
              setActionError(error.message)
            }
            return
          }
          if (web) {
            if (isSame) {
              if (!keepTab) setActiveTab('bugfix')
              return
            }
            setAddingProject(true)
            setSwitchingProject(true)
            setActionError('')
            try {
              const res = await fetch('/open', { method: 'POST', body: proj.cwd })
              const payload = await res.json().catch(() => null)
              if (!res.ok || !payload?.href) {
                if (typeof payload?.error === 'string' && payload.error.includes('文件夹不存在')) {
                  setSwitchingProject(false)
                  await refreshProjects()
                  return
                }
                throw new Error(payload?.error || '无法打开项目')
              }
              try {
                const key = 'git-bugfix:recent:v1'
                const prev = JSON.parse(localStorage.getItem(key) || '[]').filter(item => typeof item === 'string')
                localStorage.setItem(key, JSON.stringify([payload.cwd, ...prev.filter(item => item !== payload.cwd)].slice(0, 12)))
                if (keepTab) sessionStorage.setItem('git-bugfix:active-tab:v1', activeTab)
              } catch {}
              location.assign(payload.href)
            } catch (error) {
              setSwitchingProject(false)
              setActionError(error instanceof Error ? error.message : String(error))
            } finally {
              setAddingProject(false)
            }
            return
          }
          if (!keepTab) setActiveTab('bugfix')
          if (isSame) return
          setConversationId(null)
          setQuery('')
          setStatusFilter('all')
          setClearConfirm(false)
          setResetIntegrationConfirm(false)
          setTextImportOpen(false)
          setFolderImportOpen(false)
          setActionError('')
          previousBatchRunning.current = null
          onSwitchProject?.(proj)
        }, [activeTab, cwd, onSwitchProject, refreshProjects, setActionError])

        const handleAddProject = useCallback(async () => {
          if (addingProject) return
          setAddingProject(true)
          setActionError('')
          try {
            if (web) {
              const browseRes = await fetch('/browse', { method: 'POST' })
              const browseData = await browseRes.json().catch(() => null)
              if (!browseRes.ok) throw new Error(browseData?.error || '无法打开文件夹选择框')
              const folder = browseData?.folder
              if (!folder) return
              const openRes = await fetch('/open', { method: 'POST', body: folder })
              const openData = await openRes.json().catch(() => null)
              if (!openRes.ok || !openData?.href) throw new Error(openData?.error || '无法打开所选项目')
              try {
                const key = 'git-bugfix:recent:v1'
                const prev = JSON.parse(localStorage.getItem(key) || '[]').filter(item => typeof item === 'string')
                localStorage.setItem(key, JSON.stringify([openData.cwd, ...prev.filter(item => item !== openData.cwd)].slice(0, 12)))
              } catch {}
              location.assign(openData.href)
              return
            }
            const res = await fetch('projects/browse', { method: 'POST' })
            const payload = await res.json().catch(() => null)
            if (!res.ok || payload?.ok !== true) throw new Error(payload?.error || '无法添加项目')
            if (Array.isArray(payload.projects)) setProjects(payload.projects)
            if (!payload.cancelled && payload.project) {
              setNotice(`已添加项目：${payload.project.name}`)
              void handleSelectProject(payload.project)
            }
          } catch (error) {
            setActionError(error instanceof Error ? error.message : String(error))
          } finally {
            setAddingProject(false)
          }
        }, [addingProject, handleSelectProject, setActionError, setNotice])

        const handleRemoveProject = useCallback(async proj => {
          if (!proj) return
          setActionError('')
          try {
            if (web) {
              const res = await fetch('/projects/remove', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ cwd: proj.cwd }),
              })
              const payload = await res.json().catch(() => null)
              if (!res.ok || payload?.ok !== true) throw new Error(payload?.error || '无法移除项目')
              const nextList = Array.isArray(payload.projects) ? payload.projects : []
              setProjects(nextList)
              if (cwd && proj.cwd.toLowerCase() === cwd.toLowerCase() && nextList.length > 0) {
                void handleSelectProject(nextList[0])
              }
              return
            }
            const res = await fetch('projects/remove', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ id: proj.id }),
            })
            const payload = await res.json().catch(() => null)
            if (!res.ok || payload?.ok !== true) throw new Error(payload?.error || '无法移除项目')
            const nextList = Array.isArray(payload.projects) ? payload.projects : []
            setProjects(nextList)
            if (cwd && proj.cwd.toLowerCase() === cwd.toLowerCase() && nextList.length > 0) {
              void handleSelectProject(nextList[0])
            }
          } catch (error) {
            setActionError(error instanceof Error ? error.message : String(error))
          }
        }, [cwd, handleSelectProject, setActionError])
        const handleImportSkillFolder = useCallback(async (scope = 'global') => {
          if (importingSkill) return
          const targetScope = scope === 'project' ? 'project' : 'global'
          setImportingSkill(true)
          setActionError('')
          try {
            let folder = ''
            if (web) {
              const browseRes = await fetch('/browse', { method: 'POST' })
              const browseData = await browseRes.json().catch(() => null)
              if (!browseRes.ok) throw new Error(browseData?.error || '无法打开文件夹选择框')
              folder = browseData?.folder || ''
            } else {
              const browseRes = await fetch('skills/browse', { method: 'POST' })
              const browseData = await browseRes.json().catch(() => null)
              if (!browseRes.ok || browseData?.ok !== true) throw new Error(browseData?.error || '无法打开文件夹选择框')
              if (browseData.cancelled) return
              folder = browseData.folder || ''
            }
            if (!folder) return
            const response = await call(API.importSkillFolder, { scope: targetScope, folderPath: folder })
            if (response?.ok) {
              const names = Array.isArray(response.imported) ? response.imported.map(item => item.name).filter(Boolean) : []
              const destText = targetScope === 'project' ? '当前项目 .codex/skills' : '全局 .codex/skills'
              setNotice(names.length > 0 ? `已导入技能「${names.join('、')}」到${destText}` : `已导入技能到${destText}`)
            }
          } catch (error) {
            setActionError(error instanceof Error ? error.message : String(error))
          } finally {
            setImportingSkill(false)
          }
        }, [importingSkill, call, setActionError, setNotice])

        const [textImportOpen, setTextImportOpen] = useState(false)
        const [folderImportOpen, setFolderImportOpen] = useState(false)
        const [importMode, setImportMode] = useState('append')
        const [clearConfirm, setClearConfirm] = useState(false)
        const [resolvingAi, setResolvingAi] = useState(false)
        const [resetIntegrationConfirm, setResetIntegrationConfirm] = useState(false)
        const fileInputRef = useRef(null)
        const previousBatchRunning = useRef(null)

        const data = snap.data
        const settings = data?.settings ?? { parallel: 1, verify: false, autoApply: true, baseBranch: '', commitTemplate: '' }
        const ready = data?.settingsComplete === true

        const bugs = data?.bugs ?? []
        const chatBug = conversationId && bugs.find(bug => bug.conversationId === conversationId)
        useEffect(() => {
          if (conversationId && data && !chatBug) setConversationId(null)
        }, [conversationId, chatBug, data])
        const filtered = useMemo(() => {
          const needle = query.trim().toLowerCase()
          return bugs.filter(bug => {
            if (statusFilter !== 'all') {
              const fixStatus = bug.fix.status
              if (statusFilter === 'running' && fixStatus !== 'preparing' && fixStatus !== 'running') return false
              if (statusFilter !== 'running' && fixStatus !== statusFilter) return false
            }
            if (needle !== '') {
              const haystack = `${bug.id}\n${bug.title}\n${bug.analysis}\n${bug.note}`.toLowerCase()
              if (!haystack.includes(needle)) return false
            }
            return true
          })
        }, [bugs, statusFilter, query])

        const counts = data?.counts ?? {}
        const batch = data?.batch ?? { running: false }
        const merge = data?.merge ?? null
        const integration = data?.integration ?? null
        const integrationActive = integration !== null && integration.status === 'active'
        const appliedOnBranch = integration?.appliedCount ?? 0
        const canIntegrate = integrationActive && appliedOnBranch > 0 && merge === null && batch.running !== true && !batch.activeKeys?.length
          && (counts.preparing ?? 0) + (counts.running ?? 0) === 0
        const repo = data?.repo
        const mergeBug = merge === null ? undefined : bugs.find(bug => bug.key === merge.key)
        const filtersActive = query.trim() !== '' || statusFilter !== 'all'
        const idleVisible = filtered.filter(bug => bug.fix.status === 'idle' && (!nativeView || !bug.desktopThreadId))
        const idleAll = bugs.filter(bug => bug.fix.status === 'idle')
        const applyableCount = batch.activeKeys?.length ? 0 : bugs.filter(bug => (bug.fix.status === 'done' || bug.fix.status === 'pending') && (bug.fix.commitSha || bug.fix.worktree)).length

        // One batch-finished summary when the Host flips the flag.
        useEffect(() => {
          if (data === null) return
          const running = data.batch?.running === true
          if (previousBatchRunning.current === true && running === false) {
            setNotice(text(t, 'batch.finished', {
              done: counts.done ?? 0,
              applied: counts.applied ?? 0,
              merged: counts.merged ?? 0,
              question: counts.question ?? 0,
              failed: counts.failed ?? 0,
              pending: counts.pending ?? 0,
              stopped: counts.stopped ?? 0,
            }))
          }
          previousBatchRunning.current = running
        }, [data?.batch?.running, data?.batch?.finishedAt, t, setNotice])

        const saveSettings = useCallback(async next => {
          await call(API.settings, next, t('notice.settingsSaved'))
        }, [call, t])

        const onStartBatch = useCallback(() => {
          if (!data || !ready) return
          const keys = filtersActive ? idleVisible.map(bug => bug.key) : idleAll.map(bug => bug.key)
          if (keys.length === 0) {
            setActionError(t('batch.none'))
            return
          }
          void call(API.batch, { keys, parallel: settings.parallel }, t('notice.batchStarted'))
        }, [call, data, ready, filtersActive, idleVisible, idleAll, settings.parallel, setActionError, t])

        const onStop = useCallback(() => { void call(API.stop, {}, t('notice.stopped')) }, [call, t])

        const onFix = useCallback(bug => {
          void call(API.fix, { key: bug.key }, t('notice.started'))
        }, [call, t])

        const onRetry = useCallback(bug => {
          void call(API.retry, { key: bug.key, conversationId: bug.conversationId }, t('notice.retried'))
        }, [call, t])

        const onContinue = useCallback(async (bug, guidance, imagesOrSetError, maybeSetError, maybeOnSuccess) => {
          const hasImagesArg = Array.isArray(imagesOrSetError)
          const images = hasImagesArg ? imagesOrSetError : []
          const setGuidanceError = hasImagesArg ? maybeSetError : imagesOrSetError
          const onSuccess = hasImagesArg ? maybeOnSuccess : maybeSetError
          if (guidance.trim() === '' && images.length === 0) {
            setGuidanceError(t('bug.guidanceEmpty'))
            return
          }
          const response = await call(API.continue, { key: bug.key, conversationId: bug.conversationId, guidance, images }, t('notice.continuedFix'))
          if (response !== undefined) onSuccess?.()
        }, [call, t])

        const onEditDefect = useCallback(async (bug, payload, setEditError, onSuccess) => {
          if (String(payload.title ?? '').trim() === '') {
            setEditError(t('bug.editTitleEmpty'))
            return
          }
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.edit, { key: bug.key, ...payload }, text(t, 'notice.edited', { id }))
          if (response !== undefined) onSuccess?.()
        }, [call, t])

        const onMerge = useCallback(async bug => {
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.merge, { key: bug.key })
          const fix = response?.state?.bugs.find(item => item.key === bug.key)?.fix
          if (fix?.status === 'merged') setNotice(text(t, 'notice.merged', { id, branch: fix.baseBranch }))
        }, [call, setNotice, t])

        const onDiscard = useCallback(async bug => {
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.discard, { key: bug.key, conversationId: bug.conversationId })
          if (response !== undefined) setNotice(text(t, 'notice.discarded', { id }))
        }, [call, setNotice, t])

        const onMarkFixed = useCallback(async bug => {
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.markFixed, { key: bug.key })
          const fix = response?.state?.bugs.find(item => item.key === bug.key)?.fix
          if (fix?.status === 'merged') setNotice(text(t, 'notice.merged', { id, branch: fix.baseBranch }))
          if (fix?.status === 'resolved') setNotice(text(t, 'notice.markedFixed', { id }))
        }, [call, setNotice, t])

        const onDelete = useCallback(async bug => {
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.delete, { key: bug.key })
          if (response !== undefined) setNotice(text(t, 'notice.deleted', { id }))
        }, [call, setNotice, t])

        const onStopOne = useCallback(async bug => {
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.stop, { key: bug.key })
          if (response !== undefined) setNotice(text(t, 'notice.stoppedOne', { id }))
        }, [call, setNotice, t])

        const onWithdraw = useCallback(async bug => {
          const id = bug.id !== '' ? `#${bug.id}` : bug.key
          const response = await call(API.withdraw, { key: bug.key, conversationId: bug.conversationId })
          if (response !== undefined) setNotice(text(t, 'notice.withdrawn', { id }))
        }, [call, setNotice, t])

        const onRetryCleanup = useCallback(async () => {
          await call(API.cleanupRetry, {}, t('notice.cleanupRetried'))
        }, [call, t])

        const onOpenCleanup = useCallback(async targetPath => {
          await call(API.cleanupOpen, { path: targetPath })
        }, [call])

        const onDismissCleanup = useCallback(async () => {
          await call(API.cleanupDismiss, {}, t('notice.cleanupDismissed'))
        }, [call, t])


        const onImportClick = useCallback(() => {
          if (fileInputRef.current !== null) fileInputRef.current.click()
        }, [])

        const onFileChange = useCallback(event => {
          const file = event.target.files !== null && event.target.files.length > 0 ? event.target.files[0] : undefined
          event.target.value = ''
          if (file !== undefined) void importFile(file, importMode)
        }, [importFile, importMode])

        const onImportText = useCallback(async payload => {
          const response = await call(API.importText, payload)
          if (response === undefined) return false
          const id = response.bug?.id !== '' && response.bug?.id !== undefined ? `#${response.bug.id}` : (response.bug?.key ?? '')
          setNotice(text(t, 'notice.textImported', { id }))
          setTextImportOpen(false)
          return true
        }, [call, setNotice, t])

        const onImportFolder = useCallback(async payload => {
          const response = await call(API.importFolder, payload)
          if (response === undefined) return false
          const counts = response.counts ?? { added: 0, updated: 0, removed: 0, attachments: 0 }
          setNotice(text(t, 'notice.folderImported', {
            folder: response.folder?.root ?? payload.folderPath,
            added: counts.added ?? 0,
            updated: counts.updated ?? 0,
            removed: counts.removed ?? 0,
            attachments: counts.attachments ?? 0,
          }))
          const skipped = Array.isArray(counts.skippedAttachments) ? counts.skippedAttachments : []
          if (skipped.length > 0) {
            setActionError(text(t, 'notice.folderSkipped', {
              count: skipped.length,
              list: skipped.slice(0, 5).join('；') + (skipped.length > 5 ? ' …' : ''),
            }))
          }
          setFolderImportOpen(false)
          return true
        }, [call, setActionError, setNotice, t])

        const onContinueMerge = useCallback(() => {
          void call(API.mergeContinue, {}, t('notice.continued'))
        }, [call, t])

        const onAbortMerge = useCallback(() => {
          void call(API.mergeAbort, {}, t('notice.aborted'))
        }, [call, t])

        const onAiResolveMerge = useCallback(async (guidance = '') => {
          setResolvingAi(true)
          try {
            const response = await call(API.mergeAiResolve, { guidance })
            if (response !== undefined) {
              if (response.resolved === true) setNotice(response.message || t('notice.continued'))
              else if (typeof response.message === 'string' && response.message !== '') setActionError(response.message)
            }
          } finally {
            setResolvingAi(false)
          }
        }, [call, setActionError, setNotice, t])

        const onApplyAll = useCallback(async () => {
          const response = await call(API.applyAll, {})
          if (response !== undefined && response.merge === null) {
            setNotice(t('notice.appliedAll'))
          }
        }, [call, setNotice, t])

        const onOpenConflictFile = useCallback(file => {
          if (typeof ctx.sidebarRight?.openTab !== 'function') {
            setActionError('差异窗口不可用')
            return
          }
          try {
            ctx.sidebarRight.openTab(DIFF_KIND, {
              params: {
                sessionId,
                cwd,
                conflict: '1',
                file,
              },
            })
          } catch (error) {
            setActionError(error instanceof Error ? error.message : String(error))
          }
        }, [ctx, cwd, sessionId, setActionError])

        const onIntegrate = useCallback(async () => {
          if (!window.confirm('将本轮修复合并到本地分支 '+settings.baseBranch+'？请先检查文件差异和验证结果。')) return
          const response = await call(API.integrate, {})
          if (response !== undefined) {
            setResetIntegrationConfirm(false)
            if (response.merge === null) setNotice(t('integration.mergeDone'))
          }
        }, [call, setNotice, t, settings.baseBranch])

        const onResetIntegration = useCallback(async () => {
          const response = await call(API.integrationReset, {}, t('integration.resetDone'))
          if (response !== undefined) setResetIntegrationConfirm(false)
        }, [call, t])

        const onClear = useCallback(async () => {
          const response = await call(API.clear, {}, t('notice.cleared'))
          if (response !== undefined) setClearConfirm(false)
        }, [call, t])

        if (typeof cwd !== 'string' || cwd === '') {
          if (web) return h(web.Home, { title: t('page.title') })
          return h('div', { className: 'bf-root', 'data-bugfix-view': 'true' },
            h('div', { className: 'bf-scroll' }, h(EmptyState, { title: t('empty.loading'), detail: t('empty.cwdUnknown'), t })))
        }

        const statusBanners = h(React.Fragment, null,
          actionError !== '' && h('div', { className: 'bf-banner bf-banner--error', role: 'alert' },
            h('span', { className: 'bf-banner-text' }, `${t('error.title')}：${actionError}`),
            h('button', { type: 'button', className: 'bf-banner-close', onClick: () => setActionError('') }, t('error.dismiss')),
          ),
          snap.error !== '' && data !== null && h('div', { className: 'bf-banner bf-banner--stale' },
            h('span', null, `${t('error.staleTitle')}：${snap.error}`),
            h('button', { type: 'button', className: 'bf-banner-close', onClick: () => { void load() } }, t('error.staleAction')),
          ),
        )

        const header = h('header', { className: 'bf-head' },
          h('div', { className: 'bf-row bf-row--between' },
            h('div', { className: 'bf-row bf-row--tight' },
              h('img',{src:'icon.svg',width:32,height:32,alt:''}), h('span', { className: 'bf-title' }, t('page.title')),
            ),
            h('div', { className: 'bf-row bf-row--tight' },
              h('input', {
                ref: fileInputRef,
                type: 'file',
                accept: '.xlsx,.csv',
                style: { display: 'none' },
                onChange: onFileChange,
                'aria-label': t('toolbar.import'),
              }),
              h('div', { className: 'bf-import-group' },
                h('select', {
                  className: 'bf-select bf-select--small',
                  value: importMode,
                  disabled: busy,
                  'aria-label': t('import.mode'),
                  title: t('import.mode'),
                  onChange: event => setImportMode(event.target.value === 'append' ? 'append' : 'replace'),
                },
                h('option', { value: 'replace' }, t('import.replace')),
                h('option', { value: 'append' }, t('import.append')),
                ),
                h(Button, { variant: 'soft', disabled: busy || (importMode === 'replace' && batch.running === true), onClick: onImportClick, title: t('toolbar.importHint') }, t('toolbar.import')),
                h(Button, {
                  variant: 'soft',
                  disabled: busy || (importMode === 'replace' && batch.running === true),
                  onClick: () => setFolderImportOpen(value => !value),
                  title: t('toolbar.importFolderHint'),
                }, t('toolbar.importFolder')),
                h(Button, {
                  variant: 'soft',
                  disabled: busy,
                  onClick: () => setTextImportOpen(value => !value),
                  title: t('toolbar.importTextHint'),
                }, t('toolbar.importText')),
              ),
              h(Button, { variant: 'ghost', disabled: busy, onClick: () => { void call(API.rescan, {}, t('notice.rescanned')) }, title: t('toolbar.rescan') }, t('toolbar.refresh')),
            ),
          ),
          statusBanners,
          merge !== null && h(MergeBanner, {
            merge,
            bug: mergeBug,
            t,
            busy,
            resolvingAi: resolvingAi || merge?.aiResolving === true,
            onOpenConflictFile,
            onAiResolve: onAiResolveMerge,
            onContinue: onContinueMerge,
            onAbort: onAbortMerge,
          }),
          textImportOpen && data !== null && h(TextImportPanel, {
            t,
            busy,
            onSubmit: onImportText,
            onCancel: () => setTextImportOpen(false),
          }),
          folderImportOpen && data !== null && h(FolderImportPanel, {
            t,
            busy,
            initialMode: importMode,
            onSubmit: onImportFolder,
            onCancel: () => setFolderImportOpen(false),
          }),
          integration !== null
            ? h('div', { className: `bf-integration${integrationActive ? ' bf-integration--active' : ''}` },
              h('div', { className: 'bf-row bf-row--between' },
                h('div', { className: 'bf-row bf-row--tight' },
                  h('span', { className: 'bf-integration-title' }, t('integration.title')),
                  h('code', { className: 'bf-code' }, integration.branch),
                  h('span', { className: 'bf-muted' }, `${t('integration.baseLabel')} ${integration.baseBranch}`),
                  h('span', { className: 'bf-muted' }, text(t, 'integration.applied', { count: appliedOnBranch })),
                  integrationActive && integration.activeBranchExists === false && h('span', { className: 'bf-tag bf-tag--danger' }, t('integration.branchMissing')),
                  integration.status === 'merged' && h('span', { className: 'bf-tag bf-tag--success' }, text(t, 'integration.mergedAt', { branch: integration.baseBranch })),
                ),
                h('div', { className: 'bf-row bf-row--tight' },
                  canIntegrate && h(Button, {
                    variant: 'soft',
                    disabled: busy,
                    onClick: onIntegrate,
                    title: t('integration.mergeHint'),
                  }, t('integration.merge')),
                  integrationActive && !resetIntegrationConfirm && h(Button, {
                    variant: 'ghost',
                    disabled: busy,
                    onClick: () => setResetIntegrationConfirm(true),
                  }, t('integration.reset')),
                  integrationActive && resetIntegrationConfirm && h(Button, {
                    variant: 'danger',
                    disabled: busy,
                    onClick: onResetIntegration,
                  }, t('integration.resetConfirm')),
                  integrationActive && resetIntegrationConfirm && h(Button, {
                    variant: 'ghost',
                    onClick: () => setResetIntegrationConfirm(false),
                  }, t('integration.resetCancel')),
                ),
              ),
              integrationActive && resetIntegrationConfirm && h('div', { className: 'bf-muted bf-integration-hint' }, t('integration.resetHint')),
            )
            : h('div', { className: 'bf-muted bf-integration-hint' }, nativeView ? 'ChatGPT 原生修复 · 每个缺陷使用独立会话。复制请求到 ChatGPT 发送，在这里查看进度、审查差异并手动应用。' : settings.autoApply ? t('settings.autoApplyHint') : t('integration.none')),
          Array.isArray(data?.cleanupWarnings) && data.cleanupWarnings.length > 0 && h('div', { className: 'bf-banner bf-banner--warn', role: 'alert', style: { flexDirection: 'column', alignItems: 'stretch', gap: '6px' } },
            h('div', { className: 'bf-row bf-row--between' },
              h('strong', null, t('cleanup.title')),
              h('div', { className: 'bf-row bf-row--tight' },
                h(Button, { variant: 'primary', disabled: busy, onClick: onRetryCleanup }, t('cleanup.retry')),
                h(Button, { variant: 'ghost', disabled: busy, onClick: onDismissCleanup }, t('cleanup.dismiss')),
              ),
            ),
            h('div', { className: 'bf-muted' }, t('cleanup.hint')),
            data.cleanupWarnings.map((item, idx) => h('div', { key: item.path || item.branch || idx, className: 'bf-row bf-row--between', style: { gap: '8px', flexWrap: 'wrap' } },
              h('div', { className: 'bf-row bf-row--tight', style: { minWidth: 0, flex: '1 1 auto' } },
                item.path !== '' && h('code', { className: 'bf-code bf-break' }, item.path),
                item.branch !== '' && h('code', { className: 'bf-code' }, item.branch),
                item.reason !== '' && h('span', { className: 'bf-muted' }, item.reason),
              ),
              item.path !== '' && h(Button, { variant: 'ghost', disabled: busy, onClick: () => onOpenCleanup(item.path) }, t('cleanup.open')),
            )),
          ),
          h('div', { className: 'bf-row bf-row--between bf-filters' },
            h('div', { className: 'bf-row bf-row--tight' },
              nativeView ? idleVisible.length > 1 && h(NativeRequest, { project: cwd, bugs: idleVisible }) : h('button', {
                type: 'button',
                className: 'bf-btn bf-btn--primary',
                disabled: busy || !ready || batch.running === true || idleVisible.length === 0,
                title: !ready ? t('setup.title') : (idleVisible.length === 0 ? t('batch.none') : (batch.running === true ? t('batch.hint') : t('batch.startHint'))),
                onClick: onStartBatch,
              }, text(t, filtersActive ? 'batch.scopeFiltered' : 'batch.scopeAll', { count: idleVisible.length })),
              !nativeView && (bugs.some(bug => !bug.native && ['running', 'preparing'].includes(bug.fix.status)) || batch.running === true) && h(Button, { variant: 'danger-solid', onClick: onStop }, t('action.stop')),
              applyableCount > 0 && merge === null && batch.running !== true && !batch.activeKeys?.length && (counts.preparing ?? 0) + (counts.running ?? 0) === 0 && h(Button, {
                disabled: busy || !ready,
                onClick: onApplyAll,
                title: t('action.mergeHint'),
              }, text(t, 'action.applyAll', { count: applyableCount })),
              bugs.length > 0 && !clearConfirm && h(Button, {
                variant: 'ghost',
                disabled: busy || batch.running === true || (counts.preparing ?? 0) + (counts.running ?? 0) > 0 || merge !== null,
                onClick: () => setClearConfirm(true),
              }, t('action.clear')),
              bugs.length > 0 && clearConfirm && h(Button, {
                variant: 'danger',
                disabled: busy,
                onClick: onClear,
              }, t('action.clearConfirm')),
              bugs.length > 0 && clearConfirm && h(Button, {
                variant: 'ghost',
                onClick: () => setClearConfirm(false),
              }, t('action.clearCancel')),
              (counts.done ?? 0) > 0 && !ready && h('span', { className: 'bf-muted' }, t('setup.title')),
            ),
            h('div', { className: 'bf-row bf-row--tight' },
              h('input', {
                className: 'bf-search',
                type: 'search',
                value: query,
                placeholder: t('search.placeholder'),
                'aria-label': t('search.placeholder'),
                onChange: event => setQuery(event.target.value),
              }),
              h('select', {
                className: 'bf-select bf-select--small',
                value: statusFilter,
                onChange: event => setStatusFilter(event.target.value),
                'aria-label': t('filter.status'),
              },
              h('option', { value: 'all' }, t('filter.all')),
              h('option', { value: 'idle' }, t('filter.pending')),
              h('option', { value: 'running' }, t('filter.running')),
              h('option', { value: 'question' }, t('filter.question')),
              h('option', { value: 'done' }, t('filter.done')),
              h('option', { value: 'applied' }, t('filter.applied')),
              h('option', { value: 'merged' }, t('filter.merged')),
              h('option', { value: 'resolved' }, t('filter.resolved')),
              h('option', { value: 'pending' }, t('filter.pendingApply')),
              h('option', { value: 'conflict' }, t('filter.conflict')),
              h('option', { value: 'failed' }, t('filter.failed')),
              h('option', { value: 'stopped' }, t('filter.stopped')),
              ),
            ),
          ),
          h('div', { className: 'bf-row bf-row--tight bf-counts' },
            ['idle', 'running', 'question', 'done', 'applied', 'merged', 'resolved', 'pending', 'conflict', 'failed', 'stopped'].map(status => {
              const count = status === 'running' ? (counts.running ?? 0) + (counts.preparing ?? 0) : (counts[status] ?? 0)
              return count > 0
                ? h('button', {
                  key: status,
                  type: 'button',
                  className: `bf-count bf-count--${status}`,
                  onClick: () => setStatusFilter(status === 'running' ? 'running' : status),
                  title: t(STATUS_META[status].key),
                }, text(t, `counts.${status}`, { count }))
                : null
            }),
            !ready && h(React.Fragment, null,
              h('span', { className: 'bf-muted' }, nativeView && data?.repo.branch && !settings.baseBranch
                ? '首次接手时将使用当前分支 ' + data.repo.branch + ' 作为基线。' : t('settings.required')),
              h('button', { type: 'button', className: 'bf-detail-toggle', onClick: () => setActiveTab('settings') }, '前往设置'),
            ),
          ready && h('span',{className:'bf-muted'},executionNotice),
          ),
          batch.running === true && h('div', { className: 'bf-progress' },
            h('div', { className: 'bf-progress-text' }, text(t, 'batch.running', {
              done: batch.done ?? 0,
              total: batch.total ?? 0,
              parallel: settings.parallel ?? 1,
            })),
            h('div', { className: 'bf-progress-bar' }, h('div', {
              className: 'bf-progress-fill',
              style: { width: `${Math.min(100, Math.round(((batch.done ?? 0) / Math.max(1, batch.total ?? 0)) * 100))}%` },
            })),
            h('div', { className: 'bf-muted bf-progress-hint' }, t('batch.hint')),
          ),
        )

        let body
        if (snap.status === 'loading' && data === null) {
          body = h('div', { className: 'bf-scroll' }, h(EmptyState, { title: t('empty.loading'), t }))
        } else if (snap.status === 'error' && data === null) {
          const notGit = /不是 Git 仓库|not a git repository|not-git-repository/i.test(snap.error)
          body = h('div', { className: 'bf-scroll' }, h(EmptyState, {
            title: notGit ? t('empty.notGitTitle') : t('empty.errorTitle'),
            detail: notGit ? t('empty.notGitDetail') : snap.error,
            cwd,
            t,
          }))
        } else if (bugs.length === 0) {
          body = h('div', { className: 'bf-scroll' }, h(EmptyState, {
            title: t('empty.noBugs'),
            detail: t('empty.noBugsDetail'),
            cwd,
            t,
          }))
        } else if (filtered.length === 0) {
          body = h('div', { className: 'bf-scroll' }, h(EmptyState, { title: t('empty.noMatch'), cwd, t }))
        } else {
          body = h('div', { className: 'bf-scroll' }, h('div', { className: 'bf-list' },
            filtered.map(bug => h(BugBlock, {
              key: bug.conversationId,
              queued: batch.queuedKeys?.includes(bug.key),
              stopping: batch.stoppingKeys?.includes(bug.key),
              onConversation: setConversationId,
              onRelease: item => {
                if (window.confirm('请先确认原 ChatGPT 会话已停止编辑。解除绑定会保留工作区，原会话将无法继续回报本轮结果。确定解除？')) {
                  void call(API.native, { action: 'release', key: item.key, conversationId: item.conversationId, attempt: item.fix.attempt }, '已解除绑定，工作区已保留')
                }
              },
              showReply: !chatBug && (bug.fix.status === 'question' || batch.approvalKeys?.includes(bug.key)),
              bug,
              t,
              busy: busy || (batch.activeKeys?.includes(bug.key) && !['preparing', 'running'].includes(bug.fix.status)),
              ready,
              settings,
              integrationActive,
              sessionId,
              cwd,
              onFix,
              onStopOne,
              onRetry,
              onMerge,
              onDiscard,
              onMarkFixed,
              onDelete,
              onWithdraw,
              onContinue,
              onEditDefect,
            })),
          ))
        }

        const subhead = (actionError !== '' || (snap.error !== '' && data !== null)) && h('div', { className: 'bf-subhead' },
          statusBanners,
        )

        let mainContent
        if (activeTab === 'bugfix') {
          mainContent = h(React.Fragment, null, header, body)
        } else if (data === null) {
          mainContent = h(React.Fragment, null, subhead, body)
        } else if (activeTab === 'skills') {
          mainContent = h(React.Fragment, null,
            subhead,
            h(SkillsPanel, {
              state: data,
              busy,
              onSaveSkills: saveSettings,
              onRescan: () => { void call(API.rescan, {}, t('notice.rescanned')) },
              projects,
              activeProjectCwd: cwd,
              onSelectProject: proj => { void handleSelectProject(proj, { keepTab: true }) },
              onImportSkillFolder: scope => { void handleImportSkillFolder(scope) },
              onImportSkillFile: (scope, file) => { void importSkillFile(file, scope) },
              importingSkill,
            }),
          )
        } else {
          mainContent = h(React.Fragment, null,
            subhead,
            h(SettingsPanel, {
              t,
              state: data,
              busy,
              onSave: saveSettings,
              onRescan: () => { void call(API.rescan, {}, t('notice.rescanned')) },
              onRefreshBrief: nativeView ? undefined : () => { void call(API.briefRefresh, {}, t('notice.briefRefreshed')) },
              incomplete: !ready || !data.settingsConfigured,
              projects,
              activeProjectCwd: cwd,
              onSelectProject: proj => { void handleSelectProject(proj, { keepTab: true }) },
            }),
          )
        }

        const showLoadingOverlay = (snap.status === 'loading' && data !== null) || switchingProject

        return h('div', { className: 'bf-root bf-shell', 'data-bugfix-view': 'true' },
          h(Sidebar, {
            activeTab,
            onSelectTab: setActiveTab,
            collapsed: sidebarCollapsed,
            onToggleCollapse: toggleSidebar,
            bugCount: bugs.length,
            skillCount: (data?.skills ?? []).length,
            settingsIncomplete: data !== null && !ready,
            projects,
            activeProjectCwd: cwd,
            onSelectProject: handleSelectProject,
            onAddProject: handleAddProject,
            onRemoveProject: handleRemoveProject,
            addingProject,
          }),
          h('div', { className: 'bf-main' },
            mainContent,
            showLoadingOverlay && h('div', { className: 'bf-loading-overlay', role: 'status', 'aria-live': 'polite' },
              h('div', { className: 'bf-loading-card' },
                h('span', { className: 'bf-loading-spinner', 'aria-hidden': true }),
                h('span', null, t('empty.loading')),
              ),
            ),
          ),
          notice !== '' && h('div', { className: 'bf-toast', role: 'status', 'aria-live': 'polite' }, notice),
          h(ApplyProgress, { label: applyProgress ? t(applyProgress) : '' }),
          chatBug && h(ConversationPage, { key: conversationId, bug: chatBug, settings, ready, sessionId, cwd, t, load, call, postAction,
            onBack: () => setConversationId(null) }))
      }
    }

    /**
     * Build the right-sidebar diff definition.
     * @param {(key: string) => string} t - bound translator.
     * @returns {object} tab-type definition.
     */
    function diffDefinition(t) {
      return {
        id: DIFF_ID,
        kind: DIFF_KIND,
        priority: 'builtin',
        multiple: true,
        title: () => t('diff.title'),
      }
    }

    // Both panes consume the same row array. A missing peer leaves a striped gap.
    function alignedRows(data, inline = false) {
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
          const flush=()=>{
            if(inline){
              pair(removed,[])
              pair([],added)
            }else pair(removed,added)
            removed=[];added=[]
          }
          const label=(start,len)=>'差异 '+(index+1)+'  ·  '+(len?'第 '+start+' 行起':'此侧无对应行')
          if(inline) caption('差异 '+(index+1)+'  ·  −'+left+','+hunk.oldLines+'  +'+right+','+hunk.newLines)
          else caption(label(left,hunk.oldLines),label(right,hunk.newLines))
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
    function LayoutSwitcher({ layout, choose }) {
      return h('div', { role: 'group', 'aria-label': '比对方式', className: 'switcher' },
        [['stack', '上下比对'], ['side', '左右比对']].map(([key, label]) => h('button', {
          key, type: 'button', 'aria-pressed': layout === key, onClick: () => {
            if (layout === key) return
            choose(key)
            preferredLayout = key
            fetch('layout', { method: 'POST', body: key }).catch(() => {})
          },
        }, h('i', { className: key, 'aria-hidden': true }), label)))
    }

    function codeLine(row, key, side, conflict = false) {
      const inline = side === undefined
      const i = inline ? (row[1] ? 1 : 0) : side
      const cell = row[i]
      if (!cell) return h('div', { key, className: 'cr gap', 'aria-hidden': true })
      if (cell.label) return h('div', { key, className: 'cr cap' }, cell.label)
      return h('div', { key, className: 'cr pane-' + i + (cell.change ? ' changed' : '') },
        h('span', { className: 'gutter' }, inline ? row[0]?.no : cell.no),
        inline && h('span', { className: 'gutter' }, row[1]?.no),
        h('span', { className: 'sign' }, cell.change ? (conflict ? '●' : i ? '+' : '−') : ''),
        h('span', null, cell.value),
        cell.noNewline && h('small', null, '行末无换行'))
    }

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
        setLayout(value)
      }
      if(!rows.length)return h('div',{className:'bf-diff-status'},'没有可显示的文本差异')
      return h(React.Fragment,null,
        h('div',{className:'compare-tools'},
          h(LayoutSwitcher,{layout,choose}),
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
              h('div',{className:'source'},rows.map((row,k)=>codeLine(row,k,i,conflict))))))))
    }

    function useDiff(url) {
      const [state, setState] = useState({ status: 'loading' })
      useEffect(() => {
        if (!url) return
        const controller = new AbortController()
        const { signal } = controller
        setState({ status: 'loading' })
        async function read() {
          try {
            const response = await localFetch(url, { signal })
            const data = await response.json().catch(() => null)
            if (!response.ok || !data?.ok) throw Error(data?.error || 'HTTP ' + response.status)
            if (!signal.aborted) setState({ status: 'ready', data })
          } catch (error) {
            if (!signal.aborted) setState({ status: 'error', message: error.message })
          }
        }
        void read()
        return () => controller.abort()
      }, [url])
      return state
    }

    function diffNotice(state, t) {
      if (state.status === 'error') return h('div', { className: 'bf-diff-status bf-diff-status--error' },
        text(t, 'diff.error', { message: state.message }))
      const comparison = state.data?.comparison
      if (state.status === 'loading') return h('div', { className: 'bf-diff-status' }, t('diff.loading'))
      if (!comparison || comparison.kind === 'missing') return h('div', { className: 'bf-diff-status' }, t('diff.missing'))
      if (comparison.kind === 'binary') return h('div', { className: 'bf-diff-status' }, t('diff.binary'))
      return null
    }

    const ReviewDiff = React.memo(function ReviewDiff({ url, layout, t }) {
      const container = useRef(null)
      const [visible, setVisible] = useState(false)
      const [limit, setLimit] = useState(500)
      // A review may span hundreds of files. Only request nearby, expanded diffs.
      useEffect(() => {
        const observer = new IntersectionObserver(entries => {
          if (entries.some(entry => entry.isIntersecting)) {
            setVisible(true)
            observer.disconnect()
          }
        }, { rootMargin: '200px 0px' })
        observer.observe(container.current)
        return () => observer.disconnect()
      }, [])
      const state = useDiff(visible ? url : '')
      const data = state.data?.comparison
      const inline = layout === 'stack'
      const rows = useMemo(() => data?.kind === 'text' ? alignedRows(data, inline) : [], [data, inline])
      const notice = diffNotice(state, t)
      const shown = rows.slice(0, limit)
      return h('div', { ref: container, className: 'review-diff' },
        notice || (!rows.length ? h('div', { className: 'bf-diff-status' }, '没有可显示的文本差异')
          : h('div', { className: 'review-code ' + layout },
            (inline ? ['修改前后'] : ['修改前', '修改后']).map((label, i) =>
              h('div', { key: label, role: 'region', 'aria-label': label, tabIndex: 0 },
                !inline && h('div', { className: 'review-side-label' }, label),
                h('div', { className: 'source' }, shown.map((row, k) => codeLine(row, k, inline ? undefined : i))))))),
        rows.length > limit && h('button', { type: 'button', className: 'bf-btn', onClick: () => setLimit(limit + 500) },
          '继续显示（剩余 ' + (rows.length - limit) + ' 行）'))
    })

    const ReviewPanel = React.memo(function ReviewPanel({ changes, sessionId, cwd, bugKey, target, t }) {
      const [layout, setLayout] = useState(preferredLayout)
      const [collapsed, setCollapsed] = useState(new Set())
      const list = useRef(null)
      const selected = useRef(null)
      React.useLayoutEffect(() => {
        if (!target) return
        setCollapsed(new Set(target.path ? changes.map(file => file.path).filter(path => path !== target.path) : []))
        const frame = requestAnimationFrame(() => {
          if (selected.current) selected.current.scrollIntoView({ block: 'start' })
          else list.current.scrollTop = 0
        })
        return () => cancelAnimationFrame(frame)
      }, [target])
      function toggle(path) {
        const next = new Set(collapsed)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        setCollapsed(next)
      }
      return h(React.Fragment, null,
        h('div', { className: 'review-tools' }, h('strong', null, 'Review'),
          h(LayoutSwitcher, { layout, choose: setLayout })),
        h('div', { ref: list, className: 'review-list' }, changes.map(file => {
          const expanded = !collapsed.has(file.path)
          const url = API.diff + '?' + queryString({ sessionId, cwd, key: bugKey, file: file.path })
          return h('section', { key: file.path, ref: target?.path === file.path ? selected : null },
            h('button', { type: 'button', className: 'review-file', title: file.path,
              'aria-expanded': expanded, onClick: () => toggle(file.path) },
              h(ReviewFileName, { file }), chatIcon('M6 9l6 6 6-6')),
            expanded && h(ReviewDiff, { url, layout, t }))
        })))
    })

    function createDiffView(t) {
      /**
       * Compare one fixed defect file between its base commit and fix state.
       * @param {{ useTabInfo: Function }} props - slot props.
       * @returns {object} element.
       */
      return function BugFixDiffView({ useTabInfo }) {
        const { tab } = useTabInfo()
        const params = tabParams(tab)
        const contentId = typeof tab.contentId === 'string' ? tab.contentId : ''
        const sessionId = typeof params.sessionId === 'string' ? params.sessionId : ''
        const cwd = typeof params.cwd === 'string' ? params.cwd : ''
        const key = typeof params.key === 'string' ? params.key : ''
        const conflictMode = params.conflict === '1'
        const file = typeof params.file === 'string' ? params.file : ''
        const bugId = typeof params.bugId === 'string' ? params.bugId : ''
        const bugTitle = typeof params.bugTitle === 'string' ? params.bugTitle : ''
        const valid = sessionId && cwd && file && (conflictMode || key)
        const url = conflictMode
          ? `${API.conflictFile}?${queryString({ sessionId, cwd, file })}`
          : `${API.diff}?${queryString({ sessionId, cwd, key, file })}`
        const result = useDiff(valid ? url : '')
        const state = valid ? result : { status: 'error', message: t('diff.noParams') }
        useEffect(() => {
          if (contentId !== '' && file !== '') rememberTabParams(contentId, { sessionId, cwd, key, conflict: conflictMode ? '1' : '', file, bugId, bugTitle })
        }, [contentId, sessionId, cwd, key, conflictMode, file, bugId, bugTitle])

        const comparison = state.status === 'ready' ? state.data.comparison : undefined
        const shownTitle = conflictMode
          ? t('diff.conflictContext')
          : (bugId !== '' ? text(t, 'diff.context', { id: `#${bugId}` }) : '')
        const head = h('div', { className: 'bf-diff-head' },
          h('div', { className: 'bf-diff-titleblock' },
            shownTitle !== '' && h('div', { className: 'bf-diff-context', title: bugTitle }, `${shownTitle}${bugTitle === '' ? '' : ` · ${bugTitle}`}`),
            h('div', { className: 'bf-diff-title', title: file }, file),
            state.status === 'ready' && state.data.truncated === true && h('div', { className: 'bf-muted' }, t('diff.truncated')),
          ),
          comparison !== undefined && comparison.kind === 'text' && h('span', { className: 'bf-diff-stat' },
            h('span', { className: 'bf-file-add' }, text(t, 'diff.added', { count: comparison.added })),
            ' ',
            h('span', { className: 'bf-file-del' }, text(t, 'diff.deleted', { count: comparison.deleted })),
          ),
        )
        const content = diffNotice(state, t) || h(Comparison, { data: comparison, key: file })
        return h('div', { className: 'bf-diff-root' },
          h('style', null, DIFF_STYLE),
          head,
          content,
        )
      }
    }

    /**
     * Build the right-sidebar tab-title component.
     * @param {(key: string) => string} t - bound translator.
     * @returns {Function} React component.
     */
    function createDiffTitle(t) {
      return function BugFixDiffTitle({ useTabInfo }) {
        const { tab } = useTabInfo()
        const params = tabParams(tab)
        const file = typeof params.file === 'string' ? params.file : ''
        const bugId = typeof params.bugId === 'string' ? params.bugId : ''
        const short = file.split(/[\\/]/).pop() ?? ''
        const conflictMode = params.conflict === '1'
        const label = short === '' ? t('diff.title') : (conflictMode ? `⚠ ${short}` : (bugId === '' ? short : `#${bugId} ${short}`))
        return h('span', { title: file === '' ? t('diff.title') : `${text(t, 'diff.context', { id: bugId === '' ? '' : `#${bugId}` })} ${file}` }, label)
      }
    }

    /** Styles for the conversation view; only host theme tokens carry color. */
    const STYLE = `
.bf-root { position: relative; z-index: 2; display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5; }
.bf-head { position: sticky; top: 0; z-index: 3; display: flex; flex-direction: column; gap: 8px; padding: 10px 20px 10px 24px; background: var(--dsw-alias-bg-base); border-bottom: 1px solid var(--dsw-alias-border-l1); }
.bf-scroll { position: relative; z-index: 2; flex: 1 1 auto; min-height: 0; overflow: auto; padding: 12px 20px 28px 24px; }
.bf-list { display: flex; flex-direction: column; gap: 10px; width: 100%; }
.bf-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.bf-row--between { justify-content: space-between; }
.bf-row--tight { gap: 8px; }
.bf-import-group { display: inline-flex; align-items: center; gap: 6px; padding: 2px 4px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); }
.bf-title { font-size: 15px; font-weight: 600; }
.bf-muted { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.bf-inline-note { margin-left: 2px; }
.bf-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; padding: 1px 6px; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.bf-break { word-break: break-all; }
.bf-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 28px; padding: 0 12px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; }
.bf-btn:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
@media (hover: hover) {
  .bf-btn:hover:not(.bf-btn--disabled) { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
}
.bf-btn--primary { background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); border-color: transparent; color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base)); }
@media (hover: hover) {
  .bf-btn--primary:hover:not(.bf-btn--disabled) { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); }
}
.bf-btn--soft { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 38%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); }
@media (hover: hover) {
  .bf-btn--soft:hover:not(.bf-btn--disabled) { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, var(--dsw-alias-bg-layer-2)); }
}
.bf-btn--ghost { border-color: transparent; background: transparent; }
@media (hover: hover) {
  .bf-btn--ghost:hover:not(.bf-btn--disabled) { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
}
.bf-btn--danger { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color: var(--dsw-alias-state-error-primary); }
@media (hover: hover) {
  .bf-btn--danger:hover:not(.bf-btn--disabled) { background: var(--dsw-alias-interactive-bg-hover-danger, color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent)); }
}
.bf-btn--danger-solid { background: var(--dsw-alias-state-error-primary); border-color: transparent; color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base)); }
@media (hover: hover) {
  .bf-btn--danger-solid:hover:not(.bf-btn--disabled) { filter: brightness(0.92); }
}
.bf-btn--disabled, .bf-btn:disabled { opacity: .55; cursor: default; }
.bf-toast { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 1000; pointer-events: none; max-width: min(420px, calc(100% - 32px)); padding: 10px 18px; border-radius: var(--dsw-radius-md, 10px); font-size: 13px; text-align: center; background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, var(--dsw-alias-bg-base, #fff)); color: var(--dsw-alias-label-primary); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, transparent); box-shadow: 0 8px 24px rgba(15, 23, 42, .14); }
.bf-banner { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: var(--dsw-radius-md, 10px); font-size: 12px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
.bf-banner--warn { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); }
.bf-banner--stale { flex-direction: row; align-items: center; justify-content: space-between; border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.bf-banner--error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); flex-direction: row; align-items: flex-start; justify-content: space-between; gap: 12px; }
.bf-banner-title { font-weight: 600; }
.bf-banner-text { color: var(--dsw-alias-label-secondary); }
.bf-banner-line { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.bf-banner-files-wrap { display: flex; flex-direction: column; gap: 5px; }
.bf-banner-files { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.bf-banner-files--scroll { max-height: 140px; overflow: auto; padding-right: 4px; }
.bf-file-chip { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; padding: 2px 8px; border-radius: var(--dsw-radius-sm, 6px); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); cursor: pointer; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (hover: hover) { .bf-file-chip:hover { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-brand-primary); } }
.bf-banner-pre { margin: 0; padding: 6px 8px; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-layer-2); white-space: pre-wrap; word-break: break-word; font-size: 11px; max-height: 160px; overflow: auto; }
.bf-banner-close { border: 0; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 12px; white-space: nowrap; }
.bf-banner-close:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.bf-settings-panel { display: flex; flex-direction: column; gap: 10px; padding: 12px; border-radius: var(--dsw-radius-md, 10px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); max-height: 52vh; overflow: auto; }
.bf-settings-panel--required { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 50%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, transparent); }
.bf-settings-head { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.bf-settings-title { font-size: 13px; font-weight: 600; }
.bf-settings-required { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.bf-settings-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 10px 16px; }
.bf-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; min-width: 0; }
.bf-field--wide { grid-column: 1 / -1; }
.bf-field--inline { flex-direction: row; align-items: center; flex-wrap: wrap; gap: 6px; }
.bf-field-label { font-weight: 500; color: var(--dsw-alias-label-primary); }
.bf-field-hint { color: var(--dsw-alias-label-secondary); font-size: 11px; }
.bf-field-preview { color: var(--dsw-alias-label-secondary); font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; word-break: break-all; }
.bf-field-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.bf-check { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-primary); cursor: pointer; }
.bf-check--small { color: var(--dsw-alias-label-secondary); }
.bf-number { width: 64px; height: 28px; padding: 0 6px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; }
.bf-select { height: 28px; padding: 0 8px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; }
.bf-select--small { max-width: 150px; }
.bf-textarea { width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; font-family: inherit; line-height: 1.5; resize: vertical; }
.bf-search { height: 28px; width: 210px; padding: 0 10px; border-radius: var(--dsw-radius-sm, 8px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; }
.bf-search:focus-visible, .bf-select:focus-visible, .bf-number:focus-visible, .bf-textarea:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.bf-settings-actions { display: flex; gap: 8px; }
.bf-filters { gap: 12px; }
.bf-counts { gap: 6px; }
.bf-count { padding: 2px 8px; border-radius: 999px; border: 1px solid transparent; font-size: 12px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); cursor: pointer; }
.bf-count:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 1px; }
.bf-count--done, .bf-count--merged { color: var(--dsw-alias-label-primary); }
.bf-count--question { color: var(--dsw-alias-label-primary); }
.bf-count--pending, .bf-count--conflict { color: var(--dsw-alias-label-primary); }
.bf-count--failed { color: var(--dsw-alias-label-primary); }
.bf-count--idle { color: var(--dsw-alias-label-primary); }
.bf-progress { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: var(--dsw-radius-md, 10px); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent); border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, transparent); }
.bf-progress-text { font-size: 12px; font-weight: 500; }
.bf-progress-bar { height: 4px; border-radius: 999px; overflow: hidden; background: var(--dsw-alias-bg-layer-2); }
.bf-progress-fill { height: 100%; border-radius: 999px; background: var(--dsw-alias-brand-primary); transition: width .3s ease; }
.bf-progress-hint { font-size: 11px; }
.bf-bug { display: flex; flex-direction: column; gap: 8px; padding: 12px; border-radius: var(--dsw-radius-md, 12px); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-left-width: 4px; }
.bf-bug--compact { padding: 7px 12px; gap: 0; }
.bf-bug-compact-row { flex-wrap: nowrap; gap: 10px; }
.bf-bug-toggle { cursor: pointer; user-select: none; }
.bf-bug-toggle:hover .bf-collapse-icon { color: var(--dsw-alias-label-primary); }
.bf-collapse-icon { font-size: 11px; line-height: 1; color: var(--dsw-alias-label-tertiary); width: 12px; text-align: center; flex: 0 0 auto; }
.bf-collapse-hint { font-size: 11px; }
.bf-bug-compact-main { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; }
.bf-bug-title--compact { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.bf-bug--idle { border-left-color: var(--dsw-alias-border-l2); }
.bf-bug--done { border-left-color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 4%, var(--dsw-alias-bg-layer-1)); }
.bf-bug--applied, .bf-bug--merged { border-left-color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 6%, var(--dsw-alias-bg-layer-1)); }
.bf-bug--question, .bf-bug--conflict, .bf-bug--pending { border-left-color: var(--dsw-alias-state-warn-primary); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 5%, var(--dsw-alias-bg-layer-1)); }
.bf-bug--failed { border-left-color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 5%, var(--dsw-alias-bg-layer-1)); }
.bf-bug--running { border-left-color: var(--dsw-alias-brand-primary); animation: bf-pulse 1.6s ease-in-out infinite; }
@keyframes bf-pulse {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--dsw-alias-brand-primary) 0%, transparent); }
  50% { box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent); }
}
.bf-bug-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.bf-bug-titleline { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.bf-bug-id { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; font-weight: 600; padding: 1px 7px; border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-layer-2); }
.bf-bug-actions { flex-shrink: 0; }
.bf-bug-title { margin: 0; font-size: 13px; line-height: 1.55; font-weight: 500; word-break: break-word; }
.bf-bug-meta { display: flex; flex-wrap: wrap; gap: 4px 14px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
.bf-ellipsis { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bf-bug-summary { font-size: 12px; color: var(--dsw-alias-label-primary); padding: 6px 10px; border-radius: var(--dsw-radius-sm, 8px); background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 65%, transparent); border-left: 3px solid var(--dsw-alias-border-l2); white-space: pre-wrap; word-break: break-word; }
.bf-bug-brief { display: flex; flex-direction: column; gap: 3px; }
.bf-brief-row { line-height: 1.45; }
.bf-question { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: var(--dsw-radius-sm, 8px); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, transparent); border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 25%, transparent); }
.bf-question-title { font-weight: 600; font-size: 12px; }
.bf-question-body { font-size: 12px; max-height: 220px; overflow: auto; word-break: break-word; }
.bf-guidance { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.bf-thumbs { display: flex; flex-wrap: wrap; gap: 8px; }
.bf-attachments { display: flex; flex-direction: column; gap: 6px; }
.bf-files { display: flex; flex-wrap: wrap; gap: 6px; }
.bf-filechip { display: inline-flex; align-items: center; gap: 4px; max-width: min(420px, 100%); padding: 3px 8px; border-radius: var(--dsw-radius-sm, 6px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 12px; text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bf-filechip:hover { border-color: var(--dsw-alias-border-l2, var(--dsw-alias-border-l1)); }
.bf-filechip-remove { border: 0; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 13px; line-height: 1; padding: 0 2px; }
.bf-thumb { position: relative; width: 72px; height: 72px; border-radius: var(--dsw-radius-sm, 6px); overflow: hidden; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); }
.bf-thumb-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.bf-thumb-remove { position: absolute; top: 2px; right: 2px; width: 18px; height: 18px; border-radius: 50%; border: 0; background: rgba(0,0,0,0.65); color: #fff; font-size: 12px; line-height: 1; cursor: pointer; display: flex; align-items: center; justify-content: center; }
.bf-bug-note { font-size: 12px; padding: 6px 10px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-layer-2); white-space: pre-wrap; word-break: break-word; max-height: 180px; overflow: auto; }
.bf-bug-note--failed { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); }
.bf-bug-note--conflict, .bf-bug-note--pending { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); }
.bf-badge { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 9px; border-radius: 999px; font-size: 12px; font-weight: 600; white-space: nowrap; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border: 1px solid transparent; }
.bf-badge--running { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent); }
.bf-badge--done { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, transparent); }
.bf-badge--applied, .bf-badge--merged { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 22%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 50%, transparent); }
.bf-badge--question, .bf-badge--conflict, .bf-badge--pending { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 20%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); }
.bf-badge--failed { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent); }
.bf-badge--done .bf-badge-glyph, .bf-badge--applied .bf-badge-glyph, .bf-badge--merged .bf-badge-glyph { color: var(--dsw-alias-state-success-primary); }
.bf-badge--question .bf-badge-glyph, .bf-badge--conflict .bf-badge-glyph, .bf-badge--pending .bf-badge-glyph { color: var(--dsw-alias-state-warn-primary); }
.bf-badge--failed .bf-badge-glyph { color: var(--dsw-alias-state-error-primary); }
.bf-badge--running .bf-badge-glyph { color: var(--dsw-alias-brand-primary); }
.bf-badge-glyph { font-size: 12px; line-height: 1; font-weight: 700; }
.bf-spinner { display: inline-block; width: 10px; height: 10px; border-radius: 50%; border: 1.5px solid currentColor; border-right-color: transparent; animation: bf-spin .9s linear infinite; color: var(--dsw-alias-brand-primary); }
@keyframes bf-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .bf-spinner { animation-duration: 2.4s; } .bf-progress-fill { transition: none; } }
.bf-tag { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: var(--dsw-radius-sm, 5px); font-size: 11px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.bf-tag--danger { color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.bf-tag--success { color: var(--dsw-alias-label-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent); }
.bf-tag--muted { opacity: .65; }
.bf-files { display: flex; flex-direction: column; gap: 5px; }
.bf-files-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.bf-file-list { display: flex; flex-direction: column; gap: 2px; max-height: 240px; overflow: auto; padding: 4px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l1); }
.bf-file { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 26px; padding: 2px 8px; border: 0; border-radius: var(--dsw-radius-sm, 6px); background: transparent; color: var(--dsw-alias-label-primary); font-size: 12px; text-align: left; cursor: pointer; }
@media (hover: hover) { .bf-file:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); } }
.bf-file:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: -2px; }
.bf-file:disabled { cursor: default; }
.bf-file-path { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.bf-file-add { color: var(--dsw-alias-state-success-primary); font-size: 11px; font-variant-numeric: tabular-nums; }
.bf-file-del { color: var(--dsw-alias-state-error-primary); font-size: 11px; font-variant-numeric: tabular-nums; }
.bf-detail-toggle { align-self: flex-start; border: 0; background: transparent; color: var(--dsw-alias-brand-primary); font-size: 12px; cursor: pointer; padding: 2px 4px; margin-left: -4px; border-radius: var(--dsw-radius-sm, 4px); }
.bf-detail-toggle:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.bf-detail { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: var(--dsw-radius-sm, 8px); background: var(--dsw-alias-bg-layer-2); font-size: 12px; }
.bf-pre { white-space: pre-wrap; word-break: break-word; }
.bf-link { color: var(--dsw-alias-brand-primary); word-break: break-all; }
.bf-empty { display: flex; flex-direction: column; gap: 8px; align-items: center; justify-content: center; min-height: 240px; padding: 24px; text-align: center; }
.bf-empty-title { font-size: 14px; font-weight: 600; }
.bf-empty-detail { max-width: 520px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.bf-empty-path { display: flex; gap: 6px; align-items: center; font-size: 12px; }
.bf-integration { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border-radius: var(--dsw-radius-md, 10px); border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
.bf-integration--active { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 5%, var(--dsw-alias-bg-layer-1)); }
.bf-integration-title { font-size: 12px; font-weight: 600; }
.bf-integration-hint { font-size: 11px; }
/* This view is a management page, not a chat surface: while it is on screen the
   resident composer seat is hidden and the whole scrollport is handed to the
   view. The markers are the Conversation shell's own stable attributes
   (data-conversation-content, data-conversation-scroll, data-composer-seat,
   data-slot); switching to another View unmounts this component and restores
   the composer. */
[data-conversation-content]:has([data-bugfix-view]) [data-composer-seat] { display: none !important; }
[data-conversation-content]:has([data-bugfix-view]) [data-conversation-scroll] { overflow: hidden; scrollbar-gutter: auto; }
[data-conversation-content]:has([data-bugfix-view]) [data-conversation-scroll] > [data-slot='conversation.session'] { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow: hidden; }
[data-conversation-content]:has([data-bugfix-view]) [data-conversation-scroll] > [data-slot='conversation.session'] > * { display: flex; flex-direction: column; flex: 1 1 0%; min-height: 0; overflow: hidden; }
@media (max-width: 900px) {
  .bf-bug-head { flex-direction: column; align-items: stretch; }
  .bf-bug-actions { justify-content: flex-end; }
  .bf-search { width: 100%; }
}
`

    /** Styles for the right-sidebar comparison tab. */
    const DIFF_STYLE = `
.bf-diff-root { display: flex; flex-direction: column; height: 100%; min-height: 0; font-size: 12px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); }
.bf-diff-head { display: flex; align-items: flex-start; gap: 10px; padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.bf-diff-titleblock { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1 1 auto; }
.bf-diff-context { font-size: 11px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bf-diff-title { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bf-diff-stat { margin-left: auto; white-space: nowrap; }
.bf-diff-status { padding: 16px; color: var(--dsw-alias-label-secondary); }
.bf-diff-status--error { color: var(--dsw-alias-state-error-primary); }

`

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
      const {cwd,id,layout,projects,apiVersion} = await res.json()
      outdatedWorker = Boolean(cwd) && !(apiVersion >= 12)
      // Existing web tabs can still point to a worker started before installation.
      // Reopen only the bound project. A busy worker keeps its URL and can still be stopped.
      if (web && outdatedWorker) {
        const opened = await fetch('/open', { method: 'POST', body: cwd })
        const project = await opened.json()
        if (opened.ok && project.href && project.href !== location.pathname) {
          location.replace(project.href)
          return
        }
      }
      defaultProjectId = activeProjectId = id || ''
      if (cwd) document.title = cwd.split(/[\\/]/).pop() + ' · ' + t('page.title')
      preferredLayout=layout==='stack'?'stack':'side'
      const View = createView(t,{sidebarRight})
      function App() {
        const [current, setCurrent] = useState({ id: id || '', cwd: cwd || '' })
        const onSwitchProject = useCallback(proj => {
          activeProjectId = proj.id || ''
          setCurrent({ id: proj.id || '', cwd: proj.cwd || '' })
          if (proj.cwd) document.title = proj.cwd.split(/[\\/]/).pop() + ' · ' + t('page.title')
        }, [])
        const useSessions = useCallback(pick => pick({ byId: { desktop: { cwd: current.cwd } } }), [current.cwd])
        return h(View, {
          sessionId: 'desktop',
          useSessions,
          initialProjects: projects,
          onSwitchProject,
        })
      }
      ReactDOM.createRoot(document.querySelector('main')).render(h(App))
    }
    mount().catch(err=>document.querySelector('main').textContent=err.message)
})()
