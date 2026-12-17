from pathlib import Path
from base64 import b64encode
def picture(name,alt):
 data=b64encode(Path('build',name+'.png').read_bytes()).decode()
 return f'<a class="screen {name}" href="data:image/png;base64,{data}" onclick="event.preventDefault();preview(this.firstChild)"><img src="data:image/png;base64,{data}" alt="{alt}"></a>'.replace(f'href="data:image/png;base64,{data}"','href="#"')
html="""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Git 缺陷修复台 · 新手图解</title><style>
*{box-sizing:border-box}body{background:#f3f6fb;color:#142844;font:16px/1.85 "Segoe UI","Microsoft YaHei UI",sans-serif;margin:auto;max-width:970px;padding:24px 16px 70px}
header,section{background:white;border:1px solid #d9e3f1;padding:clamp(18px,4vw,40px);margin-bottom:16px;border-radius:18px}
header{background:#123460;color:#fff}h1{font-size:clamp(25px,5vw,38px);margin:8px 0}h2{margin:0 0 14px;font-size:23px;line-height:1.5}h3{font-size:17px;margin-bottom:6px}p{margin:8px 0 13px}li{margin-bottom:9px}ol,ul{padding-left:1.5em}
header small{color:#a4cffd;font-weight:bold}header a{color:#e5f5ff;margin-right:14px;text-decoration:underline;text-underline-offset:5px}
b{color:#154eab}h2 span{display:inline-block;background:#eaf2ff;color:#1d59c8;border-radius:10px;padding:0 10px;margin-right:10px}
code,blockquote{background:#eff5ff;border-radius:6px;color:#14458a;padding:3px 6px;font-size:.95em;overflow-wrap:anywhere}blockquote{padding:12px 18px;margin:12px 0;border-left:4px solid #3269dc;user-select:all}
.screen{display:block;border:1px solid #cfdaec;overflow:hidden;border-radius:10px;cursor:zoom-in;margin-top:14px}img{display:block;width:100%}a.screen img{object-fit:cover;object-position:top;aspect-ratio:1360/490}.picker img,.stack img{aspect-ratio:1360/660!important}.side img,.all img{aspect-ratio:1360/330!important}.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}
aside{background:#fff5de;padding:12px 18px;border-radius:9px;color:#774509;margin:14px 0}
dialog{border:0;padding:0;max-width:98vw;max-height:96vh;cursor:zoom-out}dialog::backdrop{background:#101d31cc}summary{cursor:pointer;color:#1752ac;font-weight:bold}details{padding:12px 0;border-bottom:1px solid #e1e9f4}
@media print{.screen,aside,h2{break-inside:avoid}body{padding:0}header{color:#142844}nav{display:none}}
</style>
<header><small>WINDOWS　/　CHATGPT · CODEX　/　0.4.1</small><h1>第一次用 Git 缺陷修复台</h1>
<p>先在演示商城里试修一条，再用自己的项目。点击任意截图可以放大，再点一次关闭。</p>
<nav><a href="#start">安装与打开</a><a href="#skills">选择技能</a><a href="#import">导入与修复</a><a href="#diff">查看差异</a><a href="#help">常见问题</a></nav></header>
<section id="start"><h2><span>1</span>安装并打开</h2>
<p><b>已经安装过的电脑</b>　完全退出 ChatGPT / Codex 桌面客户端，再重新打开。选中有 Git 提交记录的项目，新建本地对话，复制下面这句话发送。</p>
<blockquote>使用 Git 缺陷修复台，打开当前项目的工作台。</blockquote>
<p>看到浏览器出现“Git 缺陷修复台”就成功了。对话可以管理队列，表格、截图和代码对比在本机浏览器中操作。</p>
<p><b>换电脑时</b>　右键 Windows 完整包，选择“全部解压”。打开解压后的文件夹，双击 <code>01-一键安装.cmd</code>，等到显示“安装成功”后按任意键，然后重启客户端。安装到当前用户，无需管理员权限。</p>
<aside>先试用可直接双击 <strong>03-试用演示项目.cmd</strong>。它会创建一个单独的本地演示仓库，首次自动导入两条练习缺陷。打开页面不会启动修复。点击“修复”才会调用 Codex 并使用额度。</aside>
<p>要直接打开自己的项目，双击 <code>02-打开工作台.cmd</code> 选择项目根目录，或把项目文件夹拖到该文件上。请选择代码所在的 Git 仓库，缺陷表稍后再导入。</p></section>
<section id="skills"><h2><span>2</span>选择基线分支和技能</h2>
<p>第一次打开会显示设置。确认“基线分支”是你希望修复的本地分支，示例为 <code>main</code>。保留“修复完成后自动合入本地 bug-fix 分支”，并行数先用 1。需要运行项目测试时勾选“修复后编译验证”，默认关闭。</p>
"""+picture('settings','基线分支、验证和技能设置')+"""
<h3>手动多选</h3><p>点击“缺陷修复 skill”下面的下拉框，按名称搜索，逐个勾选。可以跨目录勾选，重名时看分组。按“完成选择”，再点左下角的<b>保存设置</b>。不想用时点“清空”并保存。</p>
"""+picture('picker','四个分组中勾选多个技能')+"""
<h3>按需使用全部技能</h3><p>勾选“缺陷修复 skill”右边的<b>使用全部skill</b>，再点<b>保存设置</b>。修复模型可看到全部技能的名称、来源、路径和简介，并按任务需要读取相关内容。取消勾选可恢复手选组合。每个项目单独保存。</p>
"""+picture('all','使用全部skill复选框')+"""
<p>支持项目内的 <code>.agents/skills</code>、<code>.codex/skills</code>，以及全局的 <code>%USERPROFILE%&#92;.agents&#92;skills</code> 和 <code>%USERPROFILE%&#92;.codex&#92;skills</code>。在这些目录中按“技能名 / SKILL.md”存放，新增后点工作台右上角“刷新”。</p></section>
<section id="import"><h2><span>3</span>导入一条缺陷，再点修复</h2>
<p>演示项目已经有两条记录，直接点第 101 条右边的<b>修复</b>。自己的项目可以用以下任意一种方式添加。</p>
<ul><li><b>导入表格</b>　选择 .xlsx 或 .csv。参考包内的“示例缺陷.csv”，一行写一个问题，建议列为序号、缺陷概述、详细描述。默认追加，覆盖导入会替换列表。</li>
<li><b>导入文件夹</b>　填写含表格及附件的导出目录。附件按 <code>attachments/Bug_101_标题/</code> 结构匹配编号。</li>
<li><b>文字导入</b>　描述复现步骤、当前现象和期望结果，按 Ctrl+V 可贴截图。点“添加到列表”。</li></ul>
"""+picture('list','导入示例表后先修复第一条')+"""
<p>单条成功后可用“自动修复”批量处理，先核对按钮上的数量。遇到“待补充”，打开该条缺陷，回答提示的问题并点击“继续修复”。只想停止时点“停止修复”。</p>
<aside>只对可信项目操作。修复会通过已登录的 Codex CLI 向模型提供所需的代码、缺陷、技能和相关附件。敏感内容先脱敏。插件使用本地 Git 分支，不会自动推送。</aside></section>
<section id="diff"><h2><span>4</span>点文件名，随时切换比对方向</h2>
<p>出现“已合入 bug-fix 分支”后，点击该条右边的“展开”。在“修改文件”下点击文件名，示例是 <code>cart.js</code>。此时基线分支仍保留原代码。</p>
"""+picture('expanded','展开已修复的条目并点击 cart.js')+"""
<h3>左右比对</h3><p>左边看修改前，右边看修改后。红色为删除，绿色为新增，斜纹空位用于对齐行号。</p>
"""+picture('side','左右比对界面')+"""
<h3>上下比对</h3><p>点左上角的“上下比对”，上方看修改前，下方看修改后。长代码可以横向滚动。需要分别浏览时取消勾选“同步滚动”。工作台记住上次使用的布局。</p>
"""+picture('stack','上下比对界面')+"""
<p>截图使用演示仓库和模拟修复结果，实际改动以模型输出为准。比对显示修改片段和相邻代码。按 Esc 或点右上角“关闭”回到列表。</p></section>
<section><h2><span>5</span>确认无误，再合并回项目</h2>
<p>检查本轮所有修复和验证结果。若写着“未验证”，先运行项目测试。要重做某条时可用“撤回重修”。</p>
<p>确认后点击上方<b>合并 bug-fix 分支到基线分支</b>，核对弹出的分支名，再点确定。该操作会把本轮汇总分支中的所有修复合并到本地基线。看到“已合并到基线”即完成。</p>
<p>如果提示工作区有改动，先妥善保存自己的修改。遇到冲突，点击冲突文件查看双方内容，可选择处理后继续或中止合并。</p></section>
<section id="help"><h2>常见问题</h2>
<details open><summary>客户端里找不到插件</summary><p>使用支持本地项目的 ChatGPT / Codex 桌面客户端。安装后彻底退出再启动，在插件页找到“本地 Git 工具”下的“Git 缺陷修复台”，确认已启用。也可直接双击 02 使用。网页聊天无法直接运行本机 Git。</p></details>
<details><summary>电脑提示缺少程序或未登录</summary><p>请安装 <a href="https://nodejs.org/">Node.js 20 或更新版本</a> 和 <a href="https://git-scm.com/downloads/win">Git for Windows</a>。若缺少 Codex CLI，打开 PowerShell 执行 <code>npm.cmd install -g @openai/codex</code>。再执行 <code>codex.cmd login</code> 并用 ChatGPT 账号登录。安装后重新打开终端和客户端。</p></details>
<details><summary>对话中还可以怎么说</summary><blockquote>查看当前项目的缺陷队列和修复进度。</blockquote><blockquote>只修复第 101 条，完成后给我看差异，暂时不要合并到基线。</blockquote></details>
<details><summary>如何关闭或卸载</summary><p>关掉网页不会停止进行中的任务。确认完成后双击 04，选择对应项目。工作台空闲约 30 分钟后自动退出，网址失效时重新打开即可。网址带本机访问凭证，请勿转发。</p><p>卸载请双击 99，按 Y 确认，随后重启客户端。缺陷记录和工作区位于项目的 <code>.codex-git-bugfix</code>，通过 Git 本地排除规则隐藏。卸载保留插件源文件、已创建的项目记录和本地分支。演示仓库位于用户目录的 <code>.git-bugfix-desktop/演示商城</code>。</p></details>
<details><summary>两个压缩包怎么选</summary><p>日常使用选 Windows 完整包，其中含安装程序、演示项目入口和本教程。仅当客户端提供兼容的插件 ZIP 导入入口时，才选择 Plugin 包。请勿把整个 Windows 包作为插件清单上传。个人安装使用本地插件源即可，无需发布。</p></details>
</section><dialog onclick="this.close()"><img alt="放大截图"></dialog><script>function preview(img){const d=document.querySelector('dialog');d.firstChild.src=img.src;d.showModal()}</script></html>"""
Path('desktop/00-新手图文教程.html').write_text(html,encoding='utf8')

