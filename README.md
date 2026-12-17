# Git Bugfix

Git 缺陷修复台，包含 Windows 桌面插件、网页版和上游源码快照。

- 桌面版入口为 `desktop/02-打开工作台.cmd`，安装插件可运行 `node desktop/install.mjs`。
- 网页版入口为 `web/启动网页版.cmd`。
- 使用 Node.js 20 或更高版本和 Git。运行回归测试前，在 `build` 目录执行 `npm ci`，然后回到项目根目录执行 `node --test build/test`。

## 本地资源

仓库不包含测试数据、截图和打包产物。试用演示项目、部分端到端测试和网页版打包需要自行在本地准备 `desktop/示例缺陷.csv`，列名为“序号、缺陷概述、详细描述”。重新生成图文教程需要在 `build` 下准备 `guide.py` 引用的截图。运行桌面打包脚本前请先创建 `dist` 目录。
