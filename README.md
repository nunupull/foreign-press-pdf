<div align="center">
  <img src="extension/icons/icon-128.png" width="72" height="72" alt="">
  <h1>外刊精读 PDF</h1>
  <p>把 Chrome / Edge 中的英文长文或粘贴文本，排成可以打印、批注和复习的中英双语精读讲义。</p>
  <p><a href="https://nunupull.github.io/foreign-press-pdf/">在线样张预览</a> · <a href="https://github.com/nunupull/foreign-press-pdf/releases/latest">下载 Windows 版</a> · <a href="examples/sample.pdf">查看完整样稿</a> · <a href="README.en.md">English</a> · <a href="./llms.txt">llms.txt</a> · <a href="#快速安装">快速安装</a></p>
</div>

<table>
  <tr>
    <th width="33%">双语正文 · 插图 · 同页词汇</th>
    <th width="33%">逻辑梳理 · 写作留白 · 思维导图</th>
    <th width="33%">长难句拆解 · 图例 · 文末答案</th>
  </tr>
  <tr>
    <td><a href="docs/images/reading.png"><img src="docs/images/reading.png" alt="讲义首页，左栏为中英正文、元信息与原文插图，右栏为当页词汇注释"></a></td>
    <td><a href="docs/images/study-guide.png"><img src="docs/images/study-guide.png" alt="讲义复盘页，包含带段号的逻辑梳理、带答题线的汉译英练习和彩色思维导图"></a></td>
    <td><a href="docs/images/analysis.png"><img src="docs/images/analysis.png" alt="讲义长难句解析页，包含颜色图例、分层拆解与防剧透的写作参考译文"></a></td>
  </tr>
</table>

上图来自实际生成的 PDF。样稿使用合成文章和自制插图，可通过 [sample_bundle.json](tests/fixtures/sample_bundle.json) 离线复现。

## 可以做什么

- **全文语境一致的逐段精读。** 长文分批前会先提炼全文概要、语体与统一术语表，避免前文「市议会」后文变「地方议会」、前后音标混用。支持四级起步 / 六级考研 / 雅思托福 / GRE 四档词汇难度，以及美式 / 英式 IPA 统一口径。
- **真正贴合当页的页边词汇栏。** 两遍 LaTeX 实测页高与卡片高度，当前页词条始终优先排入；最多仅在有余量时承接上一页 2 条高优先级溢出的词条并加 `P页码` 徽标，不再整本连锁串页。正文重点以红色标出，支持数字角标脚注、引语块、列表、高清主图与最多 3 张正文内嵌图表。
- **按场景切换版式与纸张。** 内置**手写批注**（大行距 / 半粗体，适合 iPad 与纸质批注）、**舒适阅读**与**省纸紧凑**三档密度，以及 **A4 / B5 / 平板 3:4** 三种纸张；可选关闭中文译文或英文释义；自动写入 PDF 书签目录与页码总数。
- **读完就能复习。** 文后附带按段号整理的全文逻辑、自适应行高不重叠的彩色思维导图、带留白答题线的汉译英练习，以及带颜色图例的分层长难句解析（参考译文默认置底防剧透，也可改为紧跟题目或隐藏）。
- **多方式接入与后台队列。** 支持网页一键入队、右上角**粘贴纯文本 / Markdown**，以及命令行离线批处理。支持连续加入多篇、关闭原标签页、随时取消排队或中止运行中的任务（自动回收子进程）、一键重试失败与清空已完成，重启浏览器自动恢复未完成队列。
- **附带导出。** 可选随 PDF 一同下载 **Anki 生词表（`.tsv`）**、**双语 Markdown（`.md`）** 与 **LaTeX 正文源码（`.tex`）**，便于导入 Anki、Cure、Obsidian 或 Notion。

## 支持的模型接口

所有配置与 API Key 均仅保存在本机浏览器存储中，由本机助手直接连接目标接口，**不设任何中间转发服务**。由于请求由本机 Python 发出，连接 Ollama 无需为浏览器配置 `OLLAMA_ORIGINS`。

| 预设 | 协议 / 默认地址 | 默认模型 | 说明 |
| --- | --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` | OpenAI 兼容，支持服务端前缀缓存 |
| OpenAI | `https://api.openai.com/v1` | `gpt-4.1-mini` | 严格 JSON Schema，不支持时自动降级 |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta` | `gemini-2.5-flash` | Gemini 原生 `responseSchema` |
| Anthropic Claude | `https://api.anthropic.com/v1` | `claude-sonnet-4-5` | Messages API，启用系统提示缓存与工具约束 |
| OpenRouter | `https://openrouter.ai/api/v1` | `openai/gpt-4.1-mini` | 聚合多家模型的 OpenAI 兼容接口 |
| 硅基流动 SiliconFlow | `https://api.siliconflow.cn/v1` | `deepseek-ai/DeepSeek-V3` | OpenAI 兼容 |
| Ollama（本机） | `http://127.0.0.1:11434/v1` | `qwen3:8b` | 连接本机模型，无需 API Key |
| 自定义接口 | 用户自行填写 | 任意模型名 | 支持 OpenAI 兼容 / Gemini / Anthropic 协议 |
| Codex CLI | 本机 Codex 进程 | 默认或自定义 | 无需 API Key，需本机已用 ChatGPT 账号登录 |

## 快速安装

适用于 **Windows 10/11 x64**，支持 **Chrome 116+** 与 **Microsoft Edge**。Windows 发布包自带便携 Python 和 Tectonic，无需另装 Python、Node.js 或 TeX Live。

1. 在 [Releases](https://github.com/nunupull/foreign-press-pdf/releases/latest) 下载 `foreign-press-pdf-*-chrome-win64.zip`，完整解压到固定目录，例如 `Documents\foreign-press-pdf`。
2. 双击目录里的 `setup-win.cmd`。它会自动为当前 Windows 用户同时注册 **Chrome 与 Edge** 的本机助手（无需管理员权限）。未安装 Codex 也不影响安装。
3. 在 Chrome 打开 `chrome://extensions`（或在 Edge 打开 `edge://extensions`），开启「开发者模式」，点击「加载已解压的扩展程序」，选择解压目录里的 **`extension`** 文件夹。
4. 点击工具栏中的「外刊精读 PDF」→ 右上角「**设置**」，选择模型预设并填入 API Key（或直接使用已登录的 Codex CLI / 本机 Ollama），点击「测试当前配置」并保存。

## 生成一份讲义

1. 打开能阅读全文的英文文章，点击「将当前文章加入队列」（或点击右上角「粘贴文本」直接粘贴 Markdown / 纯文本）。
2. 等待队列进入「已下载」。成品保存在 **浏览器下载目录 / 外刊精读**，文件名为 `YYYYMMDD 标题.pdf`（优先使用原文发布日期，缺失时用入队日期），也可从队列直接点击「显示 PDF」。

正文提取器针对 **Financial Times、Bloomberg、The Wall Street Journal、The Economist、The New York Times、The Atlantic、The New Yorker、The Guardian、Reuters、Nature、Scientific American、Substack、BBC** 做了专门适配，并结合 JSON-LD 读取作者、栏目与发布日期，同时兼容常见英文博客与文章页。订阅文章需在当前浏览器中可正常阅读全文。

## 命令行使用

也可以直接从本地 `.txt` / `.md` 生成（API Key 可通过 `READING_PDF_API_KEY`、`OPENAI_API_KEY` 等环境变量传入）：

```powershell
python .\host\cli.py article.md -o out.pdf --preset deepseek --level ielts --accent us --density standard --anki --markdown
```

直接离线复现仓库样稿（不调用任何模型）：

```powershell
python .\host\cli.py .\tests\fixtures\sample_bundle.json --from-bundle -o .\examples\sample.pdf
```

## 常见问题

| 情况 | 处理方式 |
| --- | --- |
| 无法连接本机助手 | 在浏览器当前加载的 `extension` 对应的项目根目录中重新运行 `setup-win.cmd`，再点击「检查连接」。 |
| 提示缺少 API Key 或 Codex 未登录 | 打开扩展右上角「设置」选择 DeepSeek / OpenAI / Gemini / Claude 并填写 API Key，或切到本机 Ollama；若使用 Codex CLI，先运行 `codex login`。自定义 Codex 路径可设置环境变量 `READING_PDF_CODEX`。 |
| 第一篇生成较慢 | Tectonic 首次编译需联网下载 LaTeX 宏包与字体。分批失败后可点「重试」，已完成的语境表与分组会在 24 小时内自动复用。 |
| 提示有排版警告或编译失败 | 已完成任务会直接列出缺字或溢出详情；详细日志保存在 `%LOCALAPPDATA%\foreign-press-pdf\host.log`（不含 API Key）。 |
| PDF 没有主图 | 等待图片加载完成。主图会自动以 JPEG（或小图无损 PNG）最高 1400 px 编码；若主图来自跨域 CDN，将其完整滚入视窗后再入队。 |
| 更新或卸载 | 更新时把新版 ZIP 覆盖到原目录，重新运行 `setup-win.cmd`，再在扩展页点「重新加载」。卸载时先移除扩展，再运行 `setup-win.cmd --uninstall`。 |

## 数据如何处理

点击入队时，扩展仅读取当前标签页可见的文章内容并保存在本机（队列状态与正文分键存储，下载完成后自动清理正文缓存）。正文直接发往你选择的模型接口或本机模型；图片编码、LaTeX 排版、Anki/Markdown 导出与文件保存全部在本机完成。

## 从源码运行与构建

`extension/` 是 Chrome / Edge 扩展；`host/` 是 Python 本机助手（零第三方依赖）、CLI 与 LaTeX 模板；`host/Launcher.cs` 负责连接浏览器与 Python；`tests/` 包含 Python 与 Node 单元测试。

- 直接从源码安装：运行 `setup-win.cmd` 会自动调用 Windows 自带的 .NET Framework `csc.exe` 编译 `host/reading-pdf-host.exe`（需本机已安装 Python 3.10+ 与 XeLaTeX / Tectonic）。
- 构建带便携 Python 与 Tectonic 的发布 ZIP（会校验上游 SHA-256）：

```powershell
python .\tools\package_windows.py
```

- 运行测试：

```powershell
python -m unittest discover -s tests -v
node --test tests/test_extension.mjs
```

## 协同工作流工具

本项目属于一套职责单一、本地优先、基于开放明文格式（`.md`、`.tsv`、`.srt`、`.pdf`、`.canvas`）衔接的个人开源工具链（完整总索引见 [nunupull.github.io](https://nunupull.github.io/)）：

| 使用场景 | 项目 | 衔接方式 |
| --- | --- | --- |
| 在线外文网页精读 | [ContextFlow](https://github.com/nunupull/contextflow) | 全文语境双语翻译、公式保留、单击原位留痕与本地生词本 |
| 观看外语公开课与访谈 | [SubFlow](https://github.com/nunupull/subflow) | 无字幕视频实时转写、碎轴自动字幕按句意重断句与本地音视频多格式字幕导出 |
| 打印或平板批注外刊 | **外刊精读 PDF**（本仓库） | 将英文长文排成带当页对齐词汇栏、结构图与长难句解析的双语 LaTeX 精读讲义 |
| 纸质文献与板书离线光学扫描 | [OrthoScan](https://github.com/nunupull/ortho-scan) | 零依赖物理光学三维透视寻边、曲面展平、泊松消影与红蓝批注光谱分墨，直出 `~34 KB/页` 可检索 MRC PDF |
| 文献摘录、白板理结构与长文成稿 | [Cure](https://github.com/nunupull/cure) | 基于本机 `node:sqlite` 与 Yjs 的二维白板与连续长文双向同步写作应用 |
| 桌面耳机声学调音与盲测 | [Meteor Studio](https://github.com/nunupull/meteor-studio) | 32 段双精度 PEQ、响度对齐盲测与 Equalizer APO 全局桥接工具 |

## 许可证

项目源码采用 [MIT 许可证](LICENSE)。随 Windows 包分发的第三方组件遵循各自的许可证，见 [第三方组件说明](THIRD_PARTY.md)。
