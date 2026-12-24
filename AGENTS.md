# AGENTS.md — Foreign Press PDF 开发与长期维护规范

本文件供后续接手维护的人类开发者与 AI 编程助手阅读。开始任何修改或跨代升级前，请先完整阅读全项目统一规范 **[docs/ENGINEERING_CONSTITUTION.md](./docs/ENGINEERING_CONSTITUTION.md)**，再阅读本文件、`docs/decisions/`、`BACKLOG.md` 与 `RELEASE.md`。

## 1. 产品定位与禁止破坏的边界

Foreign Press PDF（外刊精读 PDF）用于把 Chrome / Edge 当前标签页中的英文长文（或用户主动粘贴的纯文本 / Markdown）提取并排版为适合纸质打印、平板手写批注与课后复习的中英双语精读讲义（PDF 及可选 Anki `.tsv`、双语 `.md`、LaTeX `.tex`）。长期维护必须守住以下边界：

1. **单一职责，不混入在线伴读或音视频模块。** 本项目只负责离线排版、词汇与长难句讲义生成及打印导出。网页原位双语阅读与划词生词本由 `ContextFlow` 独立承担，视频与音频实时字幕由 `SubFlow` 独立承担；禁止在本扩展中常驻注入网页浮层控件、申请音视频捕获权限或合并跨场景功能。
2. **页面抽取函数必须零外部依赖自包含。** `extension/extract.js` 中的 `extractArticle` 通过 `chrome.scripting.executeScript({ func: extractArticle })` 序列化为字符串在目标标签页独立世界执行，**严禁在 `extract.js` 顶层引入 `import` 或引用函数外部作用域变量**。所有站点声明表与辅助函数必须保留在 `extractArticle` 函数体内，且不使用 `innerHTML`、`eval` 或 `new Function`。
3. **两遍实测排版与当页词汇优先。** 页边词汇栏必须经过 Tectonic / XeLaTeX 第一遍试排测量（`reading-positions.txt` 与 `reading-cards.txt`），优先排入当前页出现的词条；仅当本页仍有剩余高度时，最多承接上一页溢出的 2 条高重要度词条并标注 `P页码` 来源徽标，禁止退化为固定条数盲排或跨多页连锁串页。
4. **自有密钥本机直连、固定提示词前缀与严格脱敏。** 所有 API Key 仅保存在本机 `chrome.storage.local`（`TRUSTED_CONTEXTS`）或命令行环境变量中，由本机 Python 进程直连目标接口，不经过任何第三方中转。分批调用必须保持 `system_prompt` 静态前缀与全文术语表字节级一致以命中服务端 Prefix Cache；日志（`%LOCALAPPDATA%\foreign-press-pdf\host.log`）、异常提示与界面诊断复制必须经过 `redact` / `redactText` 剥离现代格式密钥与个人系统主目录路径。
5. **队列存储兼容与状态诚实。** 队列元数据（`readingPdfQueue`）与单任务正文缓存（`readingPdfArticle:<id>`）分键保存，同时保留旧版内联 `job.article` 的自动迁移；只有当 `chrome.downloads` 实际落盘进入 `complete` 后才将任务置为 `done` 并清理正文缓存。界面样式禁用 `rem` 且所有字号 `>= 12px`；文档、注释与界面文案保持平实自然的人类开发者表达，不使用表情符号或浮夸宣传词。

## 2. 核心目录与模块职责

- `extension/extract.js`：零依赖自包含的网页正文、标题、导语、JSON-LD 元信息与主图/正文插图抽取器，采用声明式 `SITE_PROFILES` 站点表与分层 DOM 子树裁剪。
- `extension/background.js`：后台 Service Worker，采用显式可辨识联合状态机（`idle` | `draining`）与单调代次锁（`genId`）调度 Native Messaging 生成与浏览器下载结算。
- `extension/queue-store.js`：串行化队列事务读写、单篇正文分键存取、已完成历史上限裁剪与扩展角标同步。
- `extension/paste.js`：粘贴纯文本 / Markdown 结构化解析（标题、引语、列表、段落）与安全下载文件名生成。
- `extension/settings.js`：多服务商预设归一化、配置摘要与前端诊断文本密钥/私人路径脱敏（`redactText`）。
- `extension/popup.{html,css,js}`、`extension/options.{html,css,js}`、`extension/crash-net.js`：队列操作弹窗、接口与版式设置页，以及拦截未捕获异常并支持一键复制脱敏诊断的界面兜底横幅。
- `extension/download.{html,js}`：Offscreen 文档，使用原生 `Uint8Array.fromBase64`（带类型化数组循环回退）组装 PDF / 附加导出 Blob URL 并裁剪跨域主图。
- `host/native_host.py`、`host/Launcher.cs`：Chrome / Edge Native Messaging 二进制帧协议入口、标准输入断开监听（协同取消子进程）与无黑窗 Windows 启动器。
- `host/pipeline.py`：单源版本号 `VERSION`、依赖自检与端到端生成编排入口（同时向后兼容导出拆分后的子模块符号）。
- `host/enrichment.py`：全文共享语境与统一术语表提炼（`brief`）、并发分批翻译与词汇注释对齐、24 小时断点缓存复用及全文结构/写作题生成。
- `host/compiler.py`：Tectonic / XeLaTeX 发现、两遍试排与正式编译、栏宽/行距溢出归因自动微调及附加文件导出组装。
- `host/layout.py`、`host/edition.sty`、`host/latex/reading.sty`：纸张与密度几何计算、页边词汇栏分页装箱、TikZ 三次贝塞尔曲线自适应思维导图及双栏 PDF 书签排版宏包。
- `host/providers.py`、`host/settings.py`：Codex CLI、OpenAI 兼容（DeepSeek / OpenAI / OpenRouter / SiliconFlow / Ollama）、Google Gemini（默认关闭 Flash 冗余思考预算并支持自动降级）与 Anthropic Claude 接口适配，以及服务端密钥/路径脱敏。
- `host/article.py`、`host/exporter.py`、`host/cli.py`：文章与 PNG/JPEG 尺寸边界校验、Anki `.tsv` / Markdown `.md` 导出器与离线命令行工具。
- `scripts/check-release.mjs`、`scripts/complexity-ratchet.json`、`scripts/bench-hotpaths.mjs`：单源版本号、治理契约、单文件 800 行棘轮、隐私零泄漏门禁与 `10x` 规模热路径压测基准。

## 3. 长期迭代原则（防过度修改）

1. **允许巡检后得出“本周不需要修改任何代码”的结论。** 本项目定位为按需维护的成熟工具，稳定性、排版零毛刺与抽取准确率优先于新增配置项。
2. **一轮只聚焦一件事，纯结构拆分与逻辑修改分步提交。** 所有非测试生产源码严格保持 `<= 800` 行（UI 文件建议 `<= 500` 行），禁止为修单站点问题在长函数末尾堆叠散装特判或布尔标志位。
3. **每次提交与发版必跑命令**（Python 3.10+ 与 Node.js 22+）：
   ```powershell
   python -m unittest discover -s tests -v
   node --test tests/test_extension.mjs
   node scripts/bench-hotpaths.mjs
   node scripts/check-release.mjs
   ```
   若本机已安装 Tectonic 或 XeLaTeX，修改排版宏包或 `layout.py` 后必须额外执行离线样稿实编核验：
   ```powershell
   python .\host\cli.py .\tests\fixtures\sample_bundle.json --from-bundle -o .\examples\sample.pdf
   ```

## 4. 可直接复用的每周维护提示词

- **每周巡检指令**：
  > 读取当前仓库的 `docs/ENGINEERING_CONSTITUTION.md`、`AGENTS.md`、`BACKLOG.md`、上次发布后的提交与测试结果。运行全套测试与 `node scripts/check-release.mjs` 确认基线。区分真实反馈、已复现问题和推测，按用户收益推荐本轮最值得处理的一件事并写出验收标准；若无真实缺陷，直接得出“本周不需要修改任何代码”的结论。

- **单任务开发指令**：
  > 本轮只处理选定的这一项。先在 `tests/` 补充复现该边界的测试夹具，再做最小根因收敛修改，保持 `extract.js` 零外部导入与全仓单文件 `<= 800` 行棘轮，跑通 Python 单测、Node 扩展单测、`bench-hotpaths.mjs` 与 `check-release.mjs`，最后给出验证结果、未验证风险与回退方式。

## 5. 面向新一代大模型的全面升级着手点

当未来由能力更强的新一代模型接手深化本工具时，请按 `docs/ENGINEERING_CONSTITUTION.md` 第五节协议切入，在不突破单一职责边界与现有存储兼容性的前提下，优先从以下四个锚点推进：

1. **真实外刊复杂版面离线评测集（`tests/helpers/minidom.mjs`、`extension/extract.js`）**：
   - 着手点：收集多栏深度报道、带脚注学术科普、图表说明混排与动态折叠正文的脱敏 DOM 结构夹具，量化正文召回率、噪音剔除率与元信息（作者/日期/导语）准确率，用夹具对比驱动 `SITE_PROFILES` 与通用块评分迭代。
2. **结构化输出与低成本端侧/混合推理适配（`host/providers.py`、`host/enrichment.py`）**：
   - 着手点：在不改动前端队列协议与断点缓存结构的前提下，适配新一代低延迟模型的原生严格 JSON Schema 与跨批次缓存句柄，缩短千词长文从入队到进入 LaTeX 编译的端到端等待时间。
3. **跨页图表与超高密度注释的版面几何自愈（`host/layout.py`、`host/compiler.py`、`host/edition.sty`）**：
   - 着手点：扩展 `adjust_layout` 的编译日志诊断能力，对超长化学/复合词断词、密集内嵌插图分页留白与极端长分支导图做确定性几何微调，进一步消灭 `Overfull \hbox/\vbox` 告警。
4. **跨平台免配置分发与升级迁移冒烟（`tools/package_windows.py`、`host/setup.py`）**：
   - 着手点：在现有 SHA-256 校验便携包基础上，补充覆盖旧版配置/队列种子的自动化安装、自检握手（`action: "check"`）与离线样稿编译端到端冒烟脚本。
