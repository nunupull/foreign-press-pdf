<div align="center">
  <img src="extension/icons/icon-128.png" width="72" height="72" alt="">
  <h1>外刊精读 PDF</h1>
  <p>把 Chrome 中的英文文章排成可以打印、批注和复习的中英双语讲义。</p>
  <p><a href="https://github.com/nunupull/foreign-press-pdf/releases/latest">下载 Windows 版</a> · <a href="examples/sample.pdf">查看完整样稿</a> · <a href="#快速安装">快速安装</a></p>
</div>

<table>
  <tr>
    <th width="50%">双语正文 · 插图 · 页边词汇</th>
    <th width="50%">逻辑梳理 · 写作练习 · 思维导图</th>
  </tr>
  <tr>
    <td><a href="docs/images/reading.png"><img src="docs/images/reading.png" alt="讲义首页，左栏为中英正文与原文插图，右栏为逐条词汇注释"></a></td>
    <td><a href="docs/images/study-guide.png"><img src="docs/images/study-guide.png" alt="讲义复盘页，包含带段号的逻辑梳理、汉译英练习和彩色思维导图"></a></td>
  </tr>
</table>

上图来自实际生成的 PDF。样稿使用合成文章和自制插图。

## 可以做什么

- **逐段精读。** 左栏保留英文原文、独立引语和小标题，附简体中文译文。语义紧接的短段会合并排版。已加载的文章主图和图注可放在首页。
- **按页注释。** 右栏从页首连续排入词汇、搭配、音标和双语例句。正文重点用红色标出。复杂句另有分层解析。
- **读完就能复习。** 文后有按段号整理的全文逻辑、彩色思维导图，以及两道附表达提示和参考译文的汉译英练习。
- **后台排队。** 可连续加入多篇，原文标签页可以关闭。完成后自动下载，关闭 Chrome 后下次打开会恢复未完成的队列。

## 快速安装

适用于 **Windows 10/11 x64** 和 **Chrome 116+**。请先安装 ChatGPT 桌面应用或 Codex CLI，并用能够使用 Codex 的 ChatGPT 账号登录。Windows 下载包自带便携 Python 和 Tectonic，无需另装 Python、Node.js 或 TeX Live。 [Codex CLI](https://learn.chatgpt.com/docs/codex/cli) · [登录说明](https://learn.chatgpt.com/docs/auth#sign-in-with-chatgpt)

1. 在 [Releases](https://github.com/nunupull/foreign-press-pdf/releases/latest) 下载 `foreign-press-pdf-*-chrome-win64.zip`，完整解压到固定位置，例如 `Documents\foreign-press-pdf`。
2. 双击解压目录里的 `setup-win.cmd`。它为当前 Windows 用户注册本机助手，无需管理员权限。看到「本机助手配置完成」后，在 Chrome 地址栏打开 `chrome://extensions`，开启右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择解压目录里的 **`extension`** 子文件夹。打开工具栏中的「外刊精读 PDF」，点击「检查本机连接」。

## 生成一份讲义

1. 打开能阅读全文的英文文章，在扩展里点击「将当前文章加入队列」。
2. 等待队列进入「已下载」。成品在 **Chrome 下载目录 / 外刊精读**，也可从队列点击「显示 PDF」。

文件名为 `YYYYMMDD 标题.pdf`。优先使用原文发布日期，缺失时使用入队日期。提取器适配 Financial Times、Bloomberg、The Wall Street Journal 及常见英文文章页面。订阅文章需在当前 Chrome 中可正常阅读全文。

## 常见问题

| 情况 | 处理方式 |
| --- | --- |
| 无法连接本机助手 | 在 Chrome 当前加载的扩展目录对应的项目根目录中重新运行 `setup-win.cmd`，再点击「检查本机连接」。 |
| 找不到 Codex 或提示未登录 | 打开 ChatGPT 桌面应用，或在 Codex CLI 中运行 `codex login`。如果可执行文件安装在自定义位置，可将 `READING_PDF_CODEX` 设置为其绝对路径后重启 Chrome。 |
| 第一篇生成较慢 | Tectonic 首次编译可能需要联网下载 LaTeX 宏包与字体。分组翻译失败后可点「重试」，已完成的结果可在 24 小时内复用。 |
| PDF 没有主图 | 等待图片加载。若图来自跨域 CDN，先把主图完整滚入当前视窗再入队。 |
| 更新或卸载 | 更新时把新版 ZIP 覆盖到原目录，重新运行 `setup-win.cmd`，再在 Chrome 中点「重新加载」。卸载时先移除扩展，再运行 `setup-win.cmd --uninstall`。 |

## 数据如何处理

点击入队时，扩展读取当前标签页可见的文章内容，并把队列保存在本机。正文由当前账号的 Codex 服务处理，会计入该账号的 Codex 用量。图片处理、LaTeX 排版和保存 PDF 在本机完成。

## 从源码构建

`extension/` 是 Chrome 扩展。`host/` 是 Python 本机助手及 LaTeX 模板，`host/Launcher.cs` 连接 Chrome 和 Python。发布包的构建脚本会验证 Python 与 Tectonic 的上游 SHA-256，并编译本机启动器。

在 Windows 上用 Python 3.10+ 从仓库根目录运行以下命令。构建默认使用 Windows 的 .NET Framework C# 编译器，也可通过 `--csc` 指定位置。

```powershell
python .\tools\package_windows.py
```

生成的 Windows ZIP 在 `dist/`。

## 许可证

项目源码采用 [MIT 许可证](LICENSE)。随 Windows 包分发的第三方组件遵循各自的许可证。 [第三方组件说明](THIRD_PARTY.md)
