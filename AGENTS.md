# AGENTS.md — 外刊精读 PDF (foreign-press-pdf) 开发与长期维护规范

本文件供后续接手维护的人类开发者与 AI 编程助手阅读。开始任何修改或跨代升级前，请先阅读全项目统一规范 **[docs/ENGINEERING_CONSTITUTION.md](./docs/ENGINEERING_CONSTITUTION.md)**；开始具体任务前，请先读完本文件、`BACKLOG.md` 与 `RELEASE.md`。

## 1. 产品定位与禁止破坏的边界

外刊精读 PDF（`foreign-press-pdf`）是一个将 Chrome 当前打开的英文文章自动排版为可打印双语精读讲义（含页边词汇注释、逻辑梳理、思维导图与汉译英练习）的成熟工具，处于**网站兼容性与后台队列恢复维护**阶段。长期迭代必须守住以下边界：

1. **聚焦打印讲义单一职责。** 只负责“提取当前可读英文文章 -> 调用本机已登录 Codex 生成双语讲义数据 -> 本机 Tectonic 编译双栏 PDF -> Chrome 自动下载”。禁止混入网页原位双语翻译浮层、视频字幕或需要额外部署云端后端的功能。
2. **MV3 后台队列幂等与防丢任务。** Chrome MV3 Service Worker 随时可能被浏览器休眠或重启。队列恢复（`recoverQueue`）与下载结算（`settleDownload`）必须满足：生成中途重启能自动回退为待处理并完成生成；`chrome.downloads.download` 已完成但 `downloadId` 尚未写回存储时，必须通过 `blobUrl` 认领既有下载项直接归档为 `done`，严禁触发重复下载；下载中断转入 `error` 时必须保留 `article` 供用户一键重试，并及时释放 `offscreen` 临时 `blob:` URL。
3. **保持扩展目录与便携发布包干净。** `tools/package_windows.py` 会打包 `extension/*.js` 以及经 SHA-256 严格校验的便携 Python 和 Tectonic 运行时。所有自动化测试与开发检查脚本必须放在仓库根目录的 `tests/` 与 `scripts/` 下，禁止放入 `extension/` 目录，也禁止绕过或弱化 `package_windows.py` 中的上游二进制 SHA-256 校验。
4. **保护用户本地队列与缓存兼容。** 覆盖升级扩展与本机助手时，不得破坏 `chrome.storage.local` 中的 `readingPdfQueue` 历史记录及本机 24 小时分段译文复用缓存。
5. **平实克制的文档风格。** `README.md`、发布说明与注释一律使用自然、平实的人类开发者中文，不使用表情符号，不使用夸张宣传语。

## 2. 核心目录与模块职责

- `extension/background.js`：MV3 后台队列状态机、Service Worker 重启恢复、Native Messaging 分块接收、Offscreen Blob URL 生命周期与下载结算。
- `extension/extract.js`：在当前文章标签页内提取标题、媒体来源、发布日期、正文段落及可见主图裁剪区域。
- `extension/download.js` 与 `extension/popup.js`：Offscreen 文档内组装 PDF Blob / 裁剪主图，以及弹出面板内的队列状态展示、本机连接检查和失败重试交互。
- `host/Launcher.cs` 与 `host/native_host.py`：Windows Native Messaging 无黑框启动器与标准输入输出消息协议。
- `host/pipeline.py`、`host/article.py`、`host/layout.py`、`host/latex/`：调用本机 Codex CLI 分批生成双语注释与复习模块、24 小时本地缓存复用、LaTeX 转义排版及 Tectonic 编译校样。
- `tools/package_windows.py`：校验便携 Python 与 Tectonic 的 SHA-256、编译 `reading-pdf-host.exe` 并生成附 `.sha256` 的 Windows 一体化发布包。
- `scripts/check-release.mjs`：校验 `package.json`、`package-lock.json`、`extension/manifest.json` 与 `CHANGELOG.md` 版本号一致性、治理文档完整性及敏感路径脱敏。

## 3. 长期迭代原则（防过度修改）

1. **允许巡检后得出“本周不需要修改任何代码”的结论，禁止为发版堆砌功能。** 版式与功能已成型，稳定性与外刊页面适配优先于改动讲义结构。
2. **一轮只聚焦一件事。** 优先处理队列恢复边界、外刊网页正文提取兼容性与特殊字符导致的 LaTeX 编译失败。
3. **先写失败测试，再做最小修改。** 修改队列状态机或提取逻辑前，先在 `tests/` 中补充可独立运行的回归测试。
4. **每次提交与发版必跑命令**（Node.js 24 LTS，Python 3.10+）：
   ```powershell
   npm ci
   npm test
   npm run verify:release
   python -m py_compile host\*.py tools\package_windows.py
   ```

## 4. 可直接复用的每周维护提示词

- **每周巡检指令**：
  > 读取当前仓库的 `AGENTS.md`、`BACKLOG.md`、上次发布后的提交、能访问到的用户反馈及测试结果。区分真实反馈、已复现问题和推测。按对讲义生成成功率与队列稳定性的影响推荐本周最值得解决的一件事，并写出验收标准。若资料不足，列出最小验证方法，允许得出“本周没有开发任务”的结论。不要编造需求或为了发版而添加功能。

- **单任务开发指令**：
  > 本轮只处理我选定的这一项。先写出复现该问题的自动化测试，再完成最小修改，运行 `npm test`、`npm run verify:release` 及 Python 语法编译检查，核对版本与队列升级兼容性。最后给出实际验证结果、未验证风险、候选发布说明和回退办法。保留现有用户数据和无关修改。

## 5. 面向新一代大模型的全面升级着手点

当未来由能力更强的新一代模型接手深化本工具时，请遵循 docs/ENGINEERING_CONSTITUTION.md 第五节的接手协议，在保持「预打包 Windows 压缩包开箱即用、双语排版审美克制、任务队列崩溃幂等恢复」三条基线的前提下，优先从以下三个方向切入：

1. **复杂多栏外刊正文抽取与图表/公式排版保真度**：
   - 着手点：针对深度报道中的侧边信息框、图注、嵌入式表格与公式建立离线 HTML 样本集，优化正文提取与 PDF 分页断行规则，减少孤行、跨页截断与非正文混入。
2. **精读导学（重点词汇、结构导图、写作练习）生成质量评测集**：
   - 着手点：利用新一代模型的强结构化输出与语篇分析能力，建立固定样文的输出质量评测基准，提升高价值词汇筛选针对性与思维导图层级清晰度，同时利用固定提示词前缀压缩单篇生成成本。
3. **跨平台构建与无人值守回归测试（extension/、	ests/）**：
   - 着手点：在现有 	ests/queue-recovery.test.mjs 基础上扩展端到端样稿生成快照校验，确保每次渲染管线升级后生成的 PDF 版式稳定可靠。
