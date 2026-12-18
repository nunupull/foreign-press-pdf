# 0001. MV3 后台下载队列的幂等结算与重启恢复机制

- **日期**：2026-12-19
- **状态**：已采纳

## 背景

外刊精读 PDF 的后台运行在 Chrome Manifest V3 Service Worker 中。生成一份 PDF 讲义需要经历本机 Codex 分批翻译、Tectonic 编译分块回传、Offscreen 文档创建 `blob:` URL 以及 `chrome.downloads.download` 落盘四个异步阶段。由于 MV3 Service Worker 可能在任意异步间隙被休眠或终止，且本地 `blob:` 下载往往在毫秒级内触发 `chrome.downloads.onChanged`，存在三类典型边界情况：

1. 生成阶段（`connect` / `enrich` / `layout` / `compile`）中途重启，任务若不复位会永久卡在生成状态。
2. `chrome.downloads.download` 已在浏览器侧完成，但返回的 `downloadId` 尚未写回 `chrome.storage.local` 时发生重启（或 `onChanged` 先于 `downloadId` 写回触发）；若无法关联既有下载项则会造成重复下载，若无条件回写 `status: "download"` 则会把已归档的 `done` 任务覆盖回未完成状态。
3. 下载被浏览器中断后若丢失 `article` 字段或残留旧 `downloadId` / `blobUrl`，会影响用户手动重试及后续唤醒任务的续跑。

## 决策

1. 重启恢复（`recoverQueue`）首先将所有处于生成阶段（`GENERATING`）的任务通过 `requeue` 统一重置为干净的 `queued` 状态并保留 `article`。
2. 对于处于 `download` 状态的任务，优先按整数 `downloadId` 查询 `chrome.downloads.search`，若 `downloadId` 尚未写回则退回按 `blobUrl` 查询；命中既有下载记录后仅在任务当前仍为 `download` 状态时补齐 `downloadId` 并调用 `settleDownload` 结算，不重新发起下载；仅当浏览器中确无对应下载记录时才重新入队并释放旧 `blobUrl`。
3. `settleDownload` 在按 `downloadId` 未匹配到任务时，支持二次按 `blobUrl` 匹配尚未写回 `downloadId` 的 `download` 任务；下载中断转入 `error` 状态时保留 `article` 并剔除旧 `downloadId` 与 `blobUrl`。
4. 当休眠的 Service Worker 被 `chrome.downloads.onChanged` 唤醒时，在完成恢复与当前下载结算后检查队列，若存在被复位出的 `queued` 任务则自动调用 `wake()` 续跑。

## 影响

- 消除了后台重启与极速本地 Blob 下载竞态下的重复下载与任务卡死问题，并通过独立模块实例化的单元测试固化了三条核心恢复路径。
