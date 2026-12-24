# RELEASE.md — Foreign Press PDF 发版检查与两周维护流程

## 1. 两周维护窗口节奏

| 时间 | 工作内容 | 负责人 |
| --- | --- | --- |
| 第 1 天 | 回顾过去两周实际阅读打印记录、GitHub Issues 与测试结果，最多选定 1 项真实问题放入 `BACKLOG.md` 的「进行中」；无实质问题则直接跳过本轮窗口 | 维护者 + AI |
| 第 2～7 天 | 先在 `tests/` 中补充复现该边界的单测或 DOM 夹具，再做最小根因修改，保持单文件 `<= 800` 行棘轮 | AI |
| 第 8～10 天 | 同步本机浏览器扩展目录，用真实外刊与粘贴长文日常生成 PDF 核验版面与词汇对齐效果 | 维护者 |
| 第 11～12 天 | 修复实测发现的版面或抽取边界，重编 `examples/sample.pdf` 并目视逐页核对 | AI |
| 第 13 天 | 更新 `CHANGELOG.md` 与 `BACKLOG.md`，运行全套单测、压测、发版门禁与 Windows 便携包构建脚本 | AI |
| 第 14 天 | 在干净浏览器配置文件验证新装与覆盖升级；验收通过后打标签发布 | 维护者 |

## 2. 发版前必须通过的检查清单

在仓库根目录依次执行：

```powershell
python -m unittest discover -s tests -v
node --test tests/test_extension.mjs
node scripts/bench-hotpaths.mjs
node scripts/check-release.mjs
python .\host\cli.py .\tests\fixtures\sample_bundle.json --from-bundle -o .\examples\sample.pdf
python .\tools\package_windows.py
```

在 Windows 本机人工核验三项（约 10 分钟）：

1. **连接与配置升级核验**：在已保存旧版接口设置与历史任务的 Chrome / Edge 中重新加载扩展，点击「检查连接」与「设置」，确认原有预设、API Key 和历史队列无丢失。
2. **真实网页抽取与中止恢复核验**：打开一篇英文长文点击「将当前文章加入队列」，中途测试一次「中止」确认后台 `reading-pdf-host.exe` / Python 子进程立即退出，再次入队直至生成完成并检查下载的 PDF 书签、页边词汇与思维导图版面。
3. **纯净便携包核验**：解压 `dist/foreign-press-pdf-<version>-chrome-win64.zip` 到不含个人隐私路径的测试目录，运行 `setup-win.cmd` 后确认 `reading-pdf-host.exe` 正常响应。

## 3. 发布说明规范

1. 确认 `package.json`、`extension/manifest.json`、`host/pipeline.py`（`VERSION`）与 `CHANGELOG.md` 顶部版本号一致。
2. **三句话发布说明原则**：每次 GitHub Release 说明简明写清三件事——**谁会受益、怎样升级（覆盖目录后重跑一次 `setup-win.cmd` 并在扩展页点重新加载）、还有什么已知限制**（说明本地配置保留情况及切回上一版 ZIP 的回退方式）。

## 4. 每轮发布结束留存四行记录

- **本轮版本与发布链接**：
- **这次解决了哪一个实际问题**：
- **哪项验证已通过，哪项尚未在纯净机器上验证**：
- **下一轮日常使用要观察的一个现象**：
