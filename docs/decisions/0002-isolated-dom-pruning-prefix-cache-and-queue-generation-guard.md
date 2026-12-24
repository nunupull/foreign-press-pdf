# ADR 0002：自包含分层裁剪抽取器、前缀缓存对齐与队列并发代次锁

- **状态**：已采纳（v2.3.0）
- **涉及模块**：`extension/extract.js`、`extension/background.js`、`extension/queue-store.js`、`extension/download.js`、`host/enrichment.py`、`host/providers.py`、`host/settings.py`
- **守护测试**：`tests/test_extension.mjs`、`tests/test_host.py`、`scripts/bench-hotpaths.mjs`

## 问题背景

1. **注入脚本隔离约束与选择器误伤**：Manifest V3 下 `chrome.scripting.executeScript({ func: extractArticle })` 仅将函数源码序列化后注入目标标签页执行，任何外部 ES Module `import` 都会在运行时报语法或引用错误。同时，宽泛子串选择器 `[data-testid*='ad-']` 会误命中 `lead-paragraph`、`read-more`、`head-note`；布尔短路表达式 `const wsjStory = wsj && ...` 在非 WSJ 站点且 `<h1>` 位于 `<article>` 外部（如 Financial Times 顶栏布局）时令 `wsjStory` 为 `false`，进而导致 `wsjStory?.querySelector("article")` 抛出 `TypeError`（可选链仅对 `null`/`undefined` 短路，不对 `false` 短路）。
2. **万字长文 DOM 重复扫描与 Base64 逐字节回调瓶颈**：旧版抽取器在多个候选容器上重复执行全子树 `querySelectorAll`、`closest(excluded)` 与 `compareDocumentPosition` 排序；Offscreen 下载页使用 `Uint8Array.from(atob(chunk), b => b.charCodeAt(0))` 对每个字节调用 JS 回调，组装 `10 MB` PDF 耗时逾 `1.1s`。
3. **后台队列散装布尔标志竞态**：取消正在生成的任务并立即重试或粘贴新任务时，散装全局变量（`pumping`、`wakeRequested`、`activePort`、`activeJobId`、`cancelledJobs`）难以阻止旧 Native Messaging 端口迟到的 `stage` 或 `onDisconnect` 回调污染新任务状态。
4. **多批次调用的缓存命中与默认思考链开销**：长文分批请求若在系统提示词中混入动态批次字段会破坏服务端 Prefix Cache；`gemini-2.5-flash` 默认开启的动态思考预算在确定性 JSON 翻译任务上增加了数秒首包延迟与额外计费。

## 核心决策

1. **函数内声明式 `SITE_PROFILES` + 分层 DOM 子树裁剪 + 精确节点空值**：
   - 将 15 家主流外刊规则收敛为 `extractArticle` 内部的声明式 `SITE_PROFILES` 表；容器引用统一归一化为 `Element | null`，广告属性匹配严格限定前缀/完整词/后缀（`ad-` / `ad` / `-ad`）。
   - 采用自顶向下分层裁剪遍历（遇到匹配 `excluded` 或不可见的容器直接跳过整棵子树）配合 `WeakMap` 祖先可见性缓存、纯文本叶节点免 `TreeWalker` 快路径以及原生 `Uint8Array.fromBase64`（带预分配循环回退）。在 `3,192` 节点 `10x` 长文 DOM 上抽取 `P50` 降至 `~7.5ms`，`10 MB` Base64 解码 `P50` 降至 `~5ms`。
2. **显式联合状态机与单调代次锁（`genId`）**：
   - `extension/background.js` 收敛为 `{ phase: "idle" } | { phase: "draining", wakePending, run: { jobId, genId, port, cancelled } }`；所有来自 Native Messaging 端口的阶段更新、异常与断开回调均校验 `isActiveRun(jobId, genId)`，滞后的旧代次事件一律丢弃。
3. **静态前缀锁定与思考预算按需关闭**：
   - `enrich_article` 将编辑规范、当次配置与全文 `brief` 术语表固定为同一 `shared_prefix`，各批次仅变化 `user_text`，由单测强制断言跨批次 `system_prompt` 字节级完全一致。
   - `GeminiProvider` 对未显式指定 `reasoning_effort` 的 `gemini-2.5-flash*` 默认设置 `thinkingConfig: {"thinkingBudget": 0}`，遇到不识别该字段的兼容网关返回 `HTTP 400` 时自动剥离重试。

## 权衡与影响

- `extension/extract.js` 虽不能拆分为多文件导入，但通过声明式规则表与子树裁剪将体积控制在 `~500` 行以内，并借助 `tests/helpers/minidom.mjs` 在 Node 持续集成中实现了零浏览器依赖的真实抽取与 `10x` 压测门禁。
