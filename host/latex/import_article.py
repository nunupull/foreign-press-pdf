"""Import a UTF-8 Markdown or plain-text article into the XeLaTeX project."""

import argparse
from dataclasses import dataclass, field
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


PROJECT = Path(__file__).resolve().parent
try:
    from texutil import TEX_SPECIAL, command, plain
except ImportError:
    TEX_SPECIAL = str.maketrans({
        "\\": r"\textbackslash{}", "{": r"\{", "}": r"\}", "$": r"\$",
        "&": r"\&", "#": r"\#", "%": r"\%", "_": r"\_",
        "~": r"\textasciitilde{}", "^": r"\textasciicircum{}",
    })

    def plain(text):
        return text.translate(TEX_SPECIAL)

    def command(name, *args):
        return "\\" + name + "".join("{" + arg + "}" for arg in args)
ANALYSIS_COLORS = {
    "main": "AnalysisMain", "blue": "AnalysisBlue",
    "purple": "AnalysisPurple", "green": "AnalysisGreen",
    "orange": "AnalysisOrange", "pink": "AnalysisPink", "mark": "AnalysisMark",
}
INLINE = re.compile(
    r"\*\*(?P<key>.+?)\*\*"
    r"|\[\^(?P<note>[^\]\s]+)\]"
    r"|\{\{(?P<color>main|blue|purple|green|orange|pink|mark):(?P<phrase>.+?)\}\}"
)
FOOTNOTE = re.compile(r"^\[\^([^\]\s]+)\]:\s*(.*)$")
HEADING = re.compile(r"^#{2,6}\s+(.+)$")
SECTION = {"全文逻辑梳理": "outline", "写作练习": "exercise", "长难句解析": "analysis"}
ANALYSIS_FIELD = {"背景": "AnalysisContext", "主干": "AnalysisPoint",
                  "细节": "AnalysisDetail", "译意": "AnalysisMeaning"}


@dataclass
class Paragraph:
    text: str
    headings: list[str] = field(default_factory=list)
    translation: list[str] = field(default_factory=list)
    vocabulary: list[list[str]] = field(default_factory=list)


def inline(text, notes=None, *, analysis=False, enabled=True, key="Key"):
    if not enabled:
        return plain(text)
    pieces = []
    start = 0
    for match in INLINE.finditer(text):
        pieces.append(plain(text[start:match.start()]))
        if match["key"] is not None:
            pieces.append(command("AnalysisMain" if analysis else key, plain(match["key"])))
        elif match["color"] is not None and analysis:
            pieces.append(command(ANALYSIS_COLORS[match["color"]], plain(match["phrase"])))
        elif match["note"] is not None and notes is not None:
            label = match["note"]
            if label not in notes:
                raise ValueError(f"找不到脚注定义 [^{label}]")
            pieces.append(command("ReadingFootnote", inline(notes[label], key="Word")))
        else:
            pieces.append(plain(match[0]))
        start = match.end()
    pieces.append(plain(text[start:]))
    return "".join(pieces)


def frontmatter(lines):
    if not lines or lines[0].strip() != "---":
        return {}, lines
    end = next((i for i, line in enumerate(lines[1:], 1) if line.strip() == "---"), None)
    if end is None:
        raise ValueError("文章开头的元数据需要另一行 --- 收尾")
    meta = {}
    for line in lines[1:end]:
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key, sep, value = line.partition(":")
        if not sep:
            raise ValueError(f"无法读取元数据行 {line!r}")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            value = value[1:-1]
        meta[key.strip().lower()] = value
    return meta, lines[end + 1:]


def take_footnotes(lines):
    body, notes = [], {}
    i = 0
    while i < len(lines):
        match = FOOTNOTE.match(lines[i])
        if not match:
            body.append(lines[i])
            i += 1
            continue
        label, definition = match.groups()
        if label in notes:
            raise ValueError(f"脚注定义重复 [^{label}]")
        i += 1
        parts = [definition.strip()]
        while i < len(lines) and lines[i].strip() and lines[i].startswith(("  ", "\t")):
            parts.append(lines[i].strip())
            i += 1
        notes[label] = " ".join(parts)
        body.append("")
    return body, notes


def take_sections(lines):
    sections = {name: [] for name in ("body", *SECTION.values())}
    active = "body"
    in_vocabulary = False
    for line in lines:
        item = line.strip()
        if item == "::: vocabulary":
            in_vocabulary = True
        elif item == ":::":
            in_vocabulary = False
        heading = HEADING.match(item)
        name = SECTION.get(heading[1].strip()) if heading and not in_vocabulary else None
        if name is None:
            sections[active].append(line)
        else:
            active = name
    return sections


def read_body(lines, markdown):
    paragraphs, introductory_cards, current, headings = [], [], [], []

    def flush():
        if current:
            paragraphs.append(Paragraph(" ".join(current), headings.copy()))
            current.clear()
            headings.clear()

    i = 0
    while i < len(lines):
        line = lines[i].strip()
        i += 1
        if not line:
            flush()
        elif markdown and line == "::: vocabulary":
            flush()
            target = paragraphs[-1].vocabulary if paragraphs else introductory_cards
            while i < len(lines) and lines[i].strip() != ":::":
                row = lines[i].strip()
                if row:
                    columns = [piece.replace(r"\|", "|").strip()
                               for piece in re.split(r"(?<!\\)\|", row)]
                    if not columns[0] or len(columns) > 7:
                        raise ValueError(f"词条需要词头，最多使用七列。问题行 {row!r}")
                    target.append(columns + [""] * (7 - len(columns)))
                i += 1
            if i == len(lines):
                raise ValueError("词汇块需要以独立一行 ::: 结束")
            i += 1
        elif markdown and line.startswith("> "):
            flush()
            if not paragraphs:
                raise ValueError("请将译文放在对应的英文段落后")
            paragraphs[-1].translation.append(
                re.sub(r"^译文[：:]\s*", "", line[2:].strip())
            )
        elif markdown and (heading := HEADING.match(line)):
            flush()
            headings.append(heading[1])
        else:
            current.append(line)
    flush()
    if headings:
        raise ValueError(f"小标题 {headings[0]!r} 后缺少正文")
    return paragraphs, introductory_cards


def render_vocab(cards):
    output = []
    for word, sound, kind, meaning, syn, example, gloss in cards:
        body = inline(meaning)
        if syn:
            marker = "Opp" if syn.startswith("OPPO:") else "Syn"
            body += r"\enspace " + command(marker, plain(syn.removeprefix("OPPO:").strip()))
        if example:
            body += r"\enspace " + command("Example", plain(example), plain(gloss))
        output.append(command("Vocab", plain(word), plain(sound.strip("/")), plain(kind), body))
    return output


def asset(value, name):
    if not value:
        return ""
    value = value.replace("\\", "/")
    if (not re.fullmatch(r"[\w ./-]+\.(?:pdf|png|jpe?g)", value, flags=re.IGNORECASE)
            or value.startswith("/")
            or ".." in Path(value).parts
            or not (PROJECT / value).resolve().is_relative_to(PROJECT)):
        raise ValueError(f"{name} 请填写项目目录内的 PNG、JPG 或 PDF 相对路径")
    if not (PROJECT / value).is_file():
        raise ValueError(f"找不到 {name} 的文件 {value}")
    return value


def drop_cap(text, notes, markdown):
    opening = text[:1] if text[:1] in ('"', "“", "‘") else ""
    remaining = text[len(opening):]
    if markdown and (match := re.match(r"^\*\*([A-Za-z])([^*]*)\*\*", remaining)):
        remainder = command("Key", plain(match[2])) if match[2] else ""
        cap = plain(opening) + command("textcolor", "ReadingRed", match[1])
        return cap, remainder + inline(remaining[match.end():], notes)
    if re.match(r"^[A-Za-z]", remaining):
        return plain(opening + remaining[0]), inline(remaining[1:], notes, enabled=markdown)
    return "", inline(text, notes, enabled=markdown)


def render_analysis(lines):
    output = []
    label, sentence, fields = "", [], []
    current = None

    def flush():
        if not sentence:
            if fields:
                raise ValueError("每组长难句解析需要先填英文原句")
            return
        output.append(command("AnalysisSentence", plain(label), inline(" ".join(sentence), analysis=True)))
        for name, values in fields:
            output.append(command(ANALYSIS_FIELD[name], inline(" ".join(values), analysis=True)))
        sentence.clear()
        fields.clear()

    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        if match := re.fullmatch(r"#{3,6}\s+(?:para(?:graph)?\s*)?(\d+)", line, flags=re.I):
            flush()
            label, current = match[1], None
        elif match := re.match(r"^(背景|主干|细节|译意)\s*[：:｜|]\s*(.*)$", line):
            current = [match[2]]
            fields.append((match[1], current))
        elif current is None:
            sentence.append(line)
        else:
            current.append(line)
    flush()
    return output


def render_panel(lines):
    return r"\par ".join(inline(line.strip()) for line in lines if line.strip())


def render_article(path, title_override):
    markdown = path.suffix.lower() == ".md"
    if not markdown and path.suffix.lower() != ".txt":
        raise ValueError("请选择 .md 或 .txt 文件")
    lines = path.read_text(encoding="utf-8-sig").splitlines()
    while lines and not lines[0].strip():
        lines.pop(0)
    notes = {}
    if markdown:
        meta, lines = frontmatter(lines)
        title = next((line.strip()[2:].strip() for line in lines if line.strip().startswith("# ")), "")
        if title:
            first_title = next(i for i, line in enumerate(lines) if line.strip().startswith("# "))
            lines = lines[:first_title] + lines[first_title + 1:]
        lines, notes = take_footnotes(lines)
        sections = take_sections(lines)
    else:
        meta, title, sections = {}, "", {"body": lines}

    title = title_override or meta.get("title") or title or path.stem.replace("_", " ")
    paragraphs, head_vocab = read_body(sections["body"], markdown)
    if not paragraphs:
        raise ValueError("文章需要至少一段正文")
    count = meta.get("count", "auto")
    if count.lower() == "auto":
        english = " ".join(p.text for p in paragraphs)
        english = re.sub(r"\[\^[^\]]+\]", "", english)
        count = str(len(re.findall(r"[A-Za-z0-9]+(?:[’'-][A-Za-z0-9]+)*", english)))
        if count == "0":
            count = ""
    elif count and (not count.isascii() or not count.isdecimal()):
        raise ValueError("count 请填写数字、auto 或留空")
    note_flow = meta.get("notes", "aligned").lower()
    if note_flow not in {"flow", "aligned"}:
        raise ValueError("notes 请填写 flow 或 aligned")

    cover = asset(meta.get("image", ""), "image")
    diagram = asset(meta.get("diagram", ""), "diagram")
    setup = [plain(meta.get(key, "")) for key in ("source", "section", "date", "series", "credit")]
    output = [
        "% UTF-8 content generated by import_article.py",
        command("ReadingSetup", *setup, count, plain(meta.get("issue", ""))),
        command("hypersetup", "pdftitle={" + plain(title.replace("**", "")) + "}"),
        r"\begin{ReadingColumns}",
        command(
            "ReadingHeading",
            inline(meta.get("kicker", ""), enabled=markdown), inline(title, enabled=markdown),
            inline(meta.get("title_zh", ""), enabled=markdown),
            inline(meta.get("deck", ""), enabled=markdown),
            inline(meta.get("deck_zh", ""), enabled=markdown), cover,
        ),
    ]
    if meta.get("caption") and cover:
        output.append(command("ReadingCaption", inline(meta["caption"])))
    output.extend([r"\ReadingRight"])
    if count or any(meta.get(key) for key in ("source", "date", "section", "issue")):
        output.append(r"\ReadingMetadata")
    output.extend(render_vocab(head_vocab))
    if head_vocab:
        output.append(r"\ReadingAlign")
    else:
        output.append(r"\ReadingLeft")

    first_note = next((i for i, paragraph in enumerate(paragraphs)
                       if paragraph.vocabulary), None)
    for i, paragraph in enumerate(paragraphs):
        if (paragraph.vocabulary and (note_flow == "aligned" or i == first_note)
                and (i > 0 or not head_vocab)):
            output.append(r"\ReadingAlign")
        for heading in paragraph.headings:
            output.append(command("ReadingSubheading", inline(heading)))
        if i == 0:
            capital, body = drop_cap(paragraph.text, notes, markdown)
        else:
            capital, body = "", inline(paragraph.text, notes, enabled=markdown)
        output.append(command("ReadingParagraph", capital, body))
        for translation in paragraph.translation:
            output.append(command("ReadingTranslation", inline(translation)))
        if paragraph.vocabulary:
            output.append(r"\ReadingRight")
            if i == first_note or note_flow == "aligned":
                output.append(r"\ReadingNotesStart")
            output.extend(render_vocab(paragraph.vocabulary))
            output.append(r"\ReadingLeft")
        output.append("")
    output.append(r"\end{ReadingColumns}")

    outline = render_panel(sections.get("outline", []))
    exercise = render_panel(sections.get("exercise", []))
    if outline or exercise:
        output.append(command("ReadingReview", outline, exercise))
    if diagram:
        output.append(command("ReadingDiagram", diagram))
    analysis = render_analysis(sections.get("analysis", []))
    if analysis:
        output.extend([r"\begin{ReadingAnalysis}", *analysis, r"\end{ReadingAnalysis}"])
    return "\n".join(output) + "\n"


def write_article(output, tex):
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", newline="\n", dir=output.parent, delete=False
    ) as temporary:
        temporary.write(tex)
        temp_path = Path(temporary.name)
    try:
        os.replace(temp_path, output)
    finally:
        temp_path.unlink(missing_ok=True)


def compile_pdf(engine):
    executable = shutil.which(engine)
    if not executable:
        raise ValueError(f"找不到 {engine}。请安装 XeLaTeX，或在 Overleaf 中编译 main.tex")
    if Path(executable).stem.lower() == "tectonic":
        subprocess.run([executable, "main.tex"], cwd=PROJECT, check=True)
        return
    args = [executable, "-interaction=nonstopmode", "-halt-on-error", "-file-line-error", "main.tex"]
    for _ in range(2):
        subprocess.run(args, cwd=PROJECT, check=True)


def main():
    parser = argparse.ArgumentParser(description="将 UTF-8 Markdown 或纯文本导入外刊精读版式")
    parser.add_argument("input", type=Path, help="要导入的 .md 或 .txt 文件")
    parser.add_argument("--title", help="覆盖文章标题")
    parser.add_argument("--output", type=Path, default=PROJECT / "article.tex")
    parser.add_argument("--build", action="store_true", help="导入后编译 main.pdf")
    parser.add_argument("--engine", default="xelatex", help="XeLaTeX 或 Tectonic 的命令或完整路径")
    args = parser.parse_args()

    try:
        if args.build and args.output.resolve() != PROJECT / "article.tex":
            raise ValueError("同时编译时，请将生成内容写入项目的 article.tex")
        if args.output.resolve() == args.input.resolve():
            raise ValueError("输出路径需要与原文路径不同")
        tex = render_article(args.input, args.title)
        write_article(args.output, tex)
        print(f"已写入 {args.output}", flush=True)
        if args.build:
            compile_pdf(args.engine)
            print(f"已生成 {PROJECT / 'main.pdf'}")
    except (OSError, UnicodeError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
