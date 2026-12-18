# CHANGELOG.md

本项目遵循语义化版本规范：队列稳定性、提取兼容与排版缺陷修复递增修订号（如 `2.2.2`），向后兼容的体验优化递增次版本号（如 `2.3.0`），涉及安装部署方式或队列存储不兼容变更时递增主版本号（如 `3.0.0`）。

## [2.2.2] - 2026-12-19

### 修复
- **下载状态未及写回时的幂等结算**：`settleDownload` 与 `recoverQueue` 现支持在 `downloadId` 尚未持久化前通过 `blobUrl` 匹配已完成或已中断的 Chrome 下载记录，并在写入 `downloadId` 时校验任务仍处于 `download` 状态，避免极速完成回调或后台重启将已归档的 `done` 任务回退为 `download` 或触发重复下载。
- **下载中断清理与后台唤醒续跑**：下载中断转入 `error` 状态时不再残留旧 `downloadId` 字段，完整保留 `article` 数据供一键重试；当休眠的 MV3 Service Worker 被 `chrome.downloads.onChanged` 唤醒并恢复出待处理（`queued`）任务时，自动触发队列续跑，防止任务滞留。

### 工程与维护
- **队列恢复回归测试与发版门禁**：新增 `tests/queue-recovery.test.mjs` 自动化测试（覆盖生成中重启、下载已完成但状态未写回、下载中断后重试三类核心场景），新增 `npm run verify:release` 版本与脱敏校验脚本及持续集成工作流配置（`docs/workflows/ci.yml`）。
- **数据兼容性**：从 `2.2.1` 覆盖更新扩展目录并重跑 `setup-win.cmd` 后，`chrome.storage.local` 中的既有队列历史与本机 24 小时分段译文缓存原样保留。

## [2.2.1] - 2026-12-18

### 公开版本
- 提供 Chrome MV3 扩展与 Windows 一体化便携本机助手（内置经 SHA-256 校验的便携 Python 与 Tectonic 引擎，通过 `setup-win.cmd` 免管理员权限注册）。
- 支持从英文外刊网页提取正文段落与首页配图，后台排队调用本机已登录 Codex 生成中英对照正文、页边连续词汇注释、按段号整理的全文逻辑、彩色思维导图与汉译英练习，自动编译并下载至 `外刊精读/` 目录。
