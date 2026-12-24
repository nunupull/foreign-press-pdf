# ADR 0001：两遍 LaTeX 实测页边词汇栏分页与自适应 TikZ 思维导图

- **状态**：已采纳（v2.3.0）
- **涉及模块**：`host/layout.py`、`host/compiler.py`、`host/edition.sty`、`host/latex/reading.sty`
- **守护测试**：`tests/test_host.py`（`test_sidebar_pages_prioritizes_current_page_and_caps_carry`、`test_adjust_layout_attributes_sidebar_overflow`、`test_tectonic_retry_heuristic`、`test_make_latex_and_exporters`）

## 问题背景

1. **词汇栏跨页连锁积压**：早期实现将上一页未排下的词汇卡无上限顺延到后续各页且排在当页新词之前，一旦第 1 页注释较密，后续页面的页边栏会被前几页的旧词占满，导致读者阅读第 3 页正文时右侧看到的仍是第 1～2 页的词条。
2. **LaTeX 宏参数上限与引擎差异**：新增跨页来源徽标 `P页码` 后，若直接给 `\EditionVocab` 增加第 10 个参数会触发 LaTeX `\NewDocumentCommand` 最多 9 个参数的硬限制；同时 XeTeX 引擎不提供 pdfTeX 的 `\pdfstrcmp` 原语。
3. **固定坐标思维导图重叠与生硬折线**：旧版 `\begin{picture}` 思维导图采用固定纵向步进和直角折线，遇到双行叶节点或 4～5 个分支时会出现节点边框重叠、文字贴边和局部嵌套盒子被 `\raisebox` 清空的问题；此外首次使用 TikZ 时，`tectonic --only-cached` 报 `! LaTeX Error: File 'tikz.sty' not found.` 需能自动切换在线拉取宏包。

## 核心决策

1. **两遍实测高度 + 当页词条绝对优先 + 单跳最多承接 2 条**：
   - 第一遍草稿编译（`draft=True`，Tectonic `-r 0`）通过 `\zsavepos` 与 `\vbox` 实测每个词条在正文中的实际落页（`reading-positions.txt`）及每张词汇卡的真实排版高度（`reading-cards.txt`）。
   - `sidebar_pages` 先按重要度降序排入**当前页自身**的词条；仅当当页已用高度低于容量的 `92%` 时，最多从**紧邻上一页**溢出的高重要度词条（`importance >= 4`）中承接 `2` 条（标注 `P原页码`），且绝不继续向第三页级联。
   - 通过独立前置宏 `\EditionSetBadge{P1}` 传递跨页徽标并在 `\EditionVocab` 末尾重置，保持 `\EditionVocab` 严格为 9 个必填参数；字符串比较统一使用可移植的 `\ifx` 标记对比。
2. **非嵌套 `\savebox` 自测量 TikZ 三次贝塞尔导图**：
   - 先在 `\tikzpicture` 外部用 `\EditionMapMeasureBranch` 与 `\EditionMapMeasureLeaf` 实测最大分支胶囊宽度与叶节点列宽，动态反推可用连线间距；
   - 叶节点按前驱节点真实底部坐标顺序排布，父分支胶囊利用 `calc` 锚定在该组首尾叶节点的垂直中点，并以三次贝塞尔平滑 S 曲线与空心圆环锚点连接，彻底消除双行节点重叠与盒子嵌套副作用。
   - `should_retry_tectonic_online` 优先匹配缺失 `.sty` / 字体 / 缓存特征，确保首次缺少 `tikz.sty` 时自动触发在线宏包拉取。

## 权衡与影响

- 每份讲义需执行一遍单次草稿测量与一遍正式编译（若检测到 `> 1.5pt` 的栏宽或纵向溢出，最多再按归因结果自动微调一次栏宽比例或行距），换取页边注释与当页正文稳定的空间对应关系。
