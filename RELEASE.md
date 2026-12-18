# RELEASE.md — 外刊精读 PDF 发版检查与两周迭代流程

## 1. 两周迭代窗口节奏

| 时间 | 工作内容 | 负责人 |
| --- | --- | --- |
| 第 1 天 | 回顾过去两周实际外刊打印使用情况、GitHub Issues 与测试结果，只选定 1 个最影响可用性的任务放入 `BACKLOG.md` 的「进行中」 | 维护者 + AI |
| 第 2～7 天 | 先补充可重现问题的自动化测试（`tests/` 或 Python 单测），再完成最小修复并通过本地检查 | AI |
| 第 8～10 天 | 在日常阅读多篇不同来源英文报道时实际生成并打开 PDF 检查版面、页边注释和队列恢复表现 | 维护者 |
| 第 11～12 天 | 修复实测中发现的提取或排版边角问题，复查 `extension/` 目录洁净度 | AI |
| 第 13 天 | 更新 `CHANGELOG.md` 与 `BACKLOG.md`，核对版本号并运行 `tools/package_windows.py` 生成候选 ZIP 与 `.sha256` | AI |
| 第 14 天 | 人工验收全新解压安装与旧目录覆盖升级；若当期无值得用户下载更新的改进，直接跳过本次发布窗口 | 维护者 |

## 2. 发版前必须通过的检查清单

在干净工作区（Node.js 24 LTS，Python 3.10+）依次执行：

```powershell
npm ci
npm test
npm run verify:release
python -m py_compile host\*.py tools\package_windows.py
```

在 Windows 上打包完整发行版并生成 SHA-256 校验文件：

```powershell
python .\tools\package_windows.py
```

人工核验两项（约 10 分钟）：

1. **全新解压安装核验**：将 `dist/foreign-press-pdf-X.Y.Z-chrome-win64.zip` 解压到新的测试目录，运行 `setup-win.cmd`，在 Chrome 中加载 `extension` 子文件夹，点击「检查本机连接」确认通过，并入队生成 1 篇带配图的英文文章，检查生成的双栏 PDF 可正常打开。
2. **旧版覆盖升级核验**：将新版文件覆盖到已有队列记录的原目录，重跑 `setup-win.cmd` 并在 `chrome://extensions` 点击「重新加载」，确认弹出面板中的已完成历史记录保留且新任务下载正常。

## 3. 发布说明规范

1. 确认 `package.json`、`package-lock.json`、`extension/manifest.json` 与 `CHANGELOG.md` 顶部版本完全一致。
2. GitHub Release 同时上传 `foreign-press-pdf-X.Y.Z-chrome-win64.zip` 与对应的 `.zip.sha256` 校验文件。
3. **三句话发布说明原则**：每次 GitHub Release 说明简明写清三件事——**谁会受益、怎样升级、还有什么已知限制**（写明覆盖原目录后重跑一次 `setup-win.cmd` 并刷新扩展即可保留队列记录，以及回退到上一版 ZIP 的步骤）。

## 4. 每轮发布结束留存四行记录

- **本轮版本与发布链接**：
- **这次解决了哪一个队列、提取或排版问题**：
- **哪项验证已通过，哪类网站或长文尚未覆盖验证**：
- **下一轮日常打印外刊时要观察的一个现象**：
