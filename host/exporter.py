"""Optional study-sheet exporters (Anki TSV and bilingual Markdown)."""

from article import Figure, Paragraph


def _tsv_cell(value):
    return " ".join(str(value or "").replace("\t", " ").splitlines()).strip()


def render_anki_tsv(article, cards):
    """Render selected vocabulary cards as an Anki-importable UTF-8 TSV."""
    lines = [
        "#separator:tab",
        "#html:false",
        "#columns:Term\tIPA\tPOS\tDefinition_ZH\tDefinition_EN\tSynonym\tUsage\tExample_EN\tExample_ZH\tSource\tTags",
    ]
    source = " · ".join(part for part in (article.publisher, article.title) if part)
    tag = "foreign-press"
    seen = set()
    for word in cards:
        key = word.term.casefold()
        if key in seen:
            continue
        seen.add(key)
        ipa = f"/{word.ipa}/" if word.ipa else ""
        row = [
            word.term,
            ipa,
            word.pos,
            word.definition,
            word.definition_en,
            word.synonym,
            word.usage,
            word.example,
            word.example_zh,
            source,
            tag,
        ]
        lines.append("\t".join(_tsv_cell(cell) for cell in row))
    return "\n".join(lines) + "\n"


def _yaml_quote(value):
    escaped = str(value or "").replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def render_markdown(article, notes, analyses, header, guide, cards, display_numbers, *, answer_placement="end"):
    """Render a clean bilingual Markdown study sheet for Obsidian / Cure / Notion."""
    title_zh, deck_zh = header
    lines = ["---"]
    lines.append(f"title: {_yaml_quote(article.title)}")
    if title_zh:
        lines.append(f"title_zh: {_yaml_quote(title_zh)}")
    if article.publisher:
        lines.append(f"publisher: {_yaml_quote(article.publisher)}")
    if article.section:
        lines.append(f"section: {_yaml_quote(article.section)}")
    if article.author:
        lines.append(f"author: {_yaml_quote(article.author)}")
    if article.date:
        lines.append(f"date: {_yaml_quote(article.date)}")
    if article.url:
        lines.append(f"url: {_yaml_quote(article.url)}")
    lines.append(f"words: {article.total_words}")
    lines.append("---")
    lines.append("")
    lines.append(f"# {article.title}")
    if title_zh:
        lines.append(f"## {title_zh}")
    meta = [part for part in (article.publisher, article.section, article.author, article.date, f"{article.total_words} words") if part]
    if meta:
        lines.append("")
        lines.append(" · ".join(meta))
    if article.deck:
        lines.extend(["", article.deck])
        if deck_zh:
            lines.append(f"> {deck_zh}")

    lines.extend(["", "## 正文"])
    last_group = None
    for block in article.blocks:
        if isinstance(block, Figure):
            if block.caption:
                lines.extend(["", f"*{block.caption}*"])
            continue
        if isinstance(block, str):
            lines.extend(["", f"### {block}"])
            last_group = None
            continue
        group_no = display_numbers.get(block.id, block.id)
        prefix = ""
        if group_no != last_group:
            prefix = f"**[{group_no}]** "
            last_group = group_no
        if block.kind == "quote":
            lines.extend(["", f"> {prefix}*{block.text}*"])
        elif block.kind == "list_item":
            marker = block.bullet or "-"
            lines.extend(["", f"{marker} {prefix}{block.text}"])
        else:
            lines.extend(["", f"{prefix}{block.text}"])
        detail = notes.get(block.id)
        if detail and detail.translation:
            lines.append(f"> {detail.translation}")

    if cards:
        lines.extend(["", "## 核心词汇与搭配", ""])
        lines.append("| 词条 | 音标 | 词性 | 释义 | 近义 | 例句 |")
        lines.append("| --- | --- | --- | --- | --- | --- |")
        seen = set()
        for word in cards:
            key = word.term.casefold()
            if key in seen:
                continue
            seen.add(key)
            esc = lambda s: _tsv_cell(s).replace("|", r"\|")
            meaning = esc(word.definition)
            if word.definition_en:
                meaning = f"{meaning} ({esc(word.definition_en)})"
            example = esc(word.example)
            if word.example_zh:
                example = f"{example} — {esc(word.example_zh)}" if example else esc(word.example_zh)
            lines.append(
                f"| **{esc(word.term)}** | {esc('/' + word.ipa + '/' if word.ipa else '')} "
                f"| {esc(word.pos)} | {meaning} | {esc(word.synonym)} | {example} |"
            )

    if guide:
        lines.extend(["", f"## 全文复盘：{guide.title}"])
        prev = 0
        for label, points in guide.branches:
            lines.extend(["", f"### {label}"])
            for point in points:
                start = display_numbers.get(prev + 1, prev + 1)
                end = display_numbers.get(point.end_paragraph, point.end_paragraph)
                ref = f"第 {start} 段" if start == end else f"第 {start} 至 {end} 段"
                lines.append(f"- **{ref} · {point.label}**：{point.summary}")
                prev = point.end_paragraph

        if guide.exercises:
            lines.extend(["", "### 写作练习（汉译英）"])
            for idx, (prompt, cue, _) in enumerate(guide.exercises, 1):
                lines.append(f"{idx}. {prompt}（提示：`{cue}`）")
            if answer_placement == "inline":
                lines.extend(["", "#### 参考译文"])
                for idx, (_, _, answer) in enumerate(guide.exercises, 1):
                    lines.append(f"{idx}. {answer}")

    if analyses:
        lines.extend(["", "## 长难句解析"])
        for item in analyses:
            sentence = "".join(text for _, text in item.segments)
            para = display_numbers.get(item.id, item.id)
            lines.extend([
                "",
                f"### [para {para}]",
                f"> {sentence}",
                f"- **语境**：{item.context}",
                f"- **主干**：{item.core}",
            ])
            for detail in item.details:
                lines.append(f"  - {detail}")
            lines.append(f"- **译意**：{item.meaning}")

    if guide and guide.exercises and answer_placement == "end":
        lines.extend(["", "## 写作练习参考译文"])
        for idx, (_, _, answer) in enumerate(guide.exercises, 1):
            lines.append(f"{idx}. {answer}")

    return "\n".join(lines) + "\n"
