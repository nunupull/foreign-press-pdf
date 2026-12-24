"""TeX binary discovery, two-pass LaTeX compilation, and overflow diagnostics."""

from dataclasses import replace
import os
from pathlib import Path
import re
import shutil
import subprocess

from article import Figure
from diagnostics import GenerationError, GenerationResult, write_log
from exporter import render_anki_tsv, render_markdown
from layout import PAPERS, make_latex, plan_layout, sidebar_pages
from providers import CancelledError, ProviderError, desktop_roots, find_program, run_process
from settings import Settings


ROOT = Path(__file__).resolve().parent
TEMPLATE = ROOT / "latex"
OFFLINE_TEX_PATTERNS = re.compile(
    r"only-cached|not (?:available )?in cache|cannot (?:download|connect|fetch)|"
    r"unable to (?:load|download|open|find)|trying to (?:download|include) file|"
    r"bundle|network|offline|font.+not found|file [`'][^`']+[`'] not found",
    re.IGNORECASE,
)
SYNTAX_TEX_PATTERNS = re.compile(
    r"^!\s*(?:Undefined control sequence|Missing |Extra |Runaway argument|LaTeX Error|Paragraph ended|Illegal )",
    re.MULTILINE,
)


def find_tex():
    try:
        override = find_program("READING_PDF_TEX", ())
    except ProviderError as error:
        raise GenerationError(str(error)) from None
    if override:
        return override
    bundled = ROOT / "tectonic.exe"
    if bundled.is_file():
        return bundled
    try:
        direct = find_program("READING_PDF_TEX", ("tectonic.exe", "tectonic", "xelatex.exe", "xelatex"))
    except ProviderError as error:
        raise GenerationError(str(error)) from None
    if direct:
        return direct
    configured = os.getenv("CODEX_TECTONIC_PATH", "")
    candidates = [root / "tectonic" / "tectonic.exe" for root in desktop_roots()]
    if configured:
        candidates.insert(0, Path(configured))
    found = next((exe for exe in candidates if exe.is_file()), None)
    if not found:
        raise GenerationError("找不到 Tectonic 或 XeLaTeX。请下载带便携 Tectonic 的 Windows 发布包，或安装 TeX Live / MiKTeX。")
    return found


def tex_engine_label(engine):
    name = "Tectonic" if engine.stem.lower() == "tectonic" else engine.stem
    try:
        res = run_process([engine, "--version"], ROOT, timeout=8)
        first = (res.stdout or res.stderr).splitlines()[0].strip() if (res.stdout or res.stderr) else ""
        match = re.search(r"\d+\.\d+(?:\.\d+)?", first)
        if match:
            return f"{name} {match[0]}"
    except (OSError, subprocess.TimeoutExpired, IndexError, CancelledError):
        pass
    return name


def should_retry_tectonic_online(details, timed_out=False):
    if timed_out:
        return True
    text = details or ""
    if OFFLINE_TEX_PATTERNS.search(text):
        return True
    return False


def compile_pdf(engine, work, update, *, cancel_event=None, draft=False):
    pdf_path = work / "main.pdf"
    log = work / "main.log"
    pdf_path.unlink(missing_ok=True)
    log.unlink(missing_ok=True)
    if engine.stem.lower() == "tectonic":
        command = [engine, "--untrusted", "--keep-logs"]
        if draft:
            command.extend(["-r", "0"])
        timed_out = False
        try:
            result = run_process([*command, "--only-cached", "main.tex"], work, timeout=60, cancel_event=cancel_event)
        except subprocess.TimeoutExpired:
            result = None
            timed_out = True
        first_details = ""
        if result is not None:
            first_details = (result.stdout or "") + "\n" + (result.stderr or "")
            if log.is_file():
                first_details += "\n" + log.read_text(encoding="utf-8", errors="replace")
        if (result is None or result.returncode or not pdf_path.is_file()) and should_retry_tectonic_online(first_details, timed_out):
            update("compile", resources=True)
            pdf_path.unlink(missing_ok=True)
            result = run_process([*command, "main.tex"], work, timeout=180, cancel_event=cancel_event)
    else:
        command = [engine, "-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error", "main.tex"]
        result = run_process(command, work, timeout=90, cancel_event=cancel_event)
        if not draft and not result.returncode:
            result = run_process(command, work, timeout=90, cancel_event=cancel_event)
    details = log.read_text(encoding="utf-8", errors="replace") if log.is_file() else ""
    combined = details + "\n" + (result.stdout or "") + "\n" + (result.stderr or "")
    if result.returncode or not pdf_path.is_file():
        log_lines = details.splitlines()
        bang = next((i for i, line in enumerate(log_lines) if line.lstrip().startswith("!")), None)
        if bang is not None:
            excerpt = "\n".join(log_lines[max(0, bang - 2):bang + 10])
        else:
            excerpt = "\n".join(line for line in combined.splitlines() if line.strip())[-1200:]
        write_log(f"LaTeX compile failed ({engine.name}):\n{excerpt}")
        err_line = log_lines[bang].strip() if bang is not None else ""
        hint = f"（{err_line[:90]}）" if err_line else ""
        raise GenerationError(f"LaTeX 编译失败{hint}。译文已缓存，重试会直接复用。")
    pdf = pdf_path.read_bytes()
    if not pdf.startswith(b"%PDF-") or len(pdf) > 12 * 1024 * 1024:
        raise GenerationError("PDF 文件无效或超过 12 MB。请尝试较短的文章。")
    return pdf, details if details.strip() else combined


def layout_issues(details):
    missing_chars = sorted(set(re.findall(r"Missing character: There is no ([^\r\n(]+)", details)))
    overflow_matches = re.findall(r"Overfull \\([hv])box \(([0-9.]+)pt too (?:wide|high)\)", details)
    overflows = [float(size) for _, size in overflow_matches]
    return len(missing_chars), max(overflows, default=0.0)


def describe_warnings(details):
    messages = []
    missing = sorted({
        m.strip() for m in re.findall(r"Missing character: There is no ([^\r\n(]+)", details) if m.strip()
    })
    if missing:
        sample = "、".join(missing[:6]) + (" 等" if len(missing) > 6 else "")
        messages.append(f"缺少字形（{len(missing)} 处）：{sample}")
    over_h = [float(s) for s in re.findall(r"Overfull \\hbox \(([0-9.]+)pt too wide\)", details) if float(s) > 1.5]
    if over_h:
        messages.append(f"有 {len(over_h)} 处横向轻微溢出（最大 {max(over_h):.1f}pt）")
    over_v = [float(s) for s in re.findall(r"Overfull \\vbox \(([0-9.]+)pt too high\)", details) if float(s) > 1.5]
    if over_v:
        messages.append(f"有 {len(over_v)} 处纵向轻微溢出（最大 {max(over_v):.1f}pt）")
    return messages


def _overflow_sources(details, body_source, sidebar_source):
    """Attribute Overfull \\hbox warnings to body vs sidebar using both line contents and TeX input stack."""
    body_hit = False
    sidebar_hit = False
    body_lines = body_source.splitlines()
    sidebar_lines = sidebar_source.splitlines()
    current_file = "article.tex"
    for raw in details.splitlines():
        if "reading-sidebar.tex" in raw and "(" in raw:
            current_file = "reading-sidebar.tex"
        elif "article.tex" in raw and "(" in raw:
            current_file = "article.tex"
        match = re.search(r"Overfull \\hbox \(([0-9.]+)pt too wide\) in paragraph at lines? (\d+)", raw)
        if not match or float(match[1]) <= 1.5:
            continue
        lineno = int(match[2])
        if current_file == "reading-sidebar.tex":
            sidebar_hit = True
            continue
        if 0 < lineno <= len(body_lines):
            line = body_lines[lineno - 1].lstrip()
            if line.startswith((r"\ReadingParagraph", r"\ReadingTranslation", r"\EditionBodyHeading", r"\EditionQuote", r"\EditionListItem")):
                body_hit = True
                continue
        if 0 < lineno <= len(sidebar_lines) and sidebar_lines[lineno - 1].lstrip().startswith(r"\EditionVocab"):
            sidebar_hit = True
    return body_hit, sidebar_hit


def adjust_layout(plan, details, body_source, sidebar_source=""):
    body_hit, sidebar_hit = _overflow_sources(details, body_source, sidebar_source)
    if sidebar_hit and not body_hit:
        plan = replace(plan, columns="notes")
    elif body_hit and not sidebar_hit:
        plan = replace(plan, columns="body")
    if re.search(r"Overfull \\vbox \(([0-9.]+)pt too high\)", details):
        if any(float(s) > 2.0 for s in re.findall(r"Overfull \\vbox \(([0-9.]+)pt too high\)", details)):
            plan = replace(plan, spacing="compact")
    return plan


def read_measurements(path):
    data = {}
    for line in path.read_text(encoding="ascii").splitlines():
        key, value = line.split(":", 1)
        data[int(key) if key.isdigit() else key] = int(value)
    return data


def _write_figures(article, work):
    figure_files = {}
    if article.figure:
        lead_name = f"lead.{article.figure.ext}"
        (work / lead_name).write_bytes(article.figure.data)
        figure_files["lead"] = lead_name
    inline_index = 0
    for block in article.blocks:
        if isinstance(block, Figure):
            inline_index += 1
            name = f"fig-{inline_index}.{block.ext}"
            (work / name).write_bytes(block.data)
            figure_files[id(block)] = name
    return figure_files


def compile_edition(article, notes, analyses, header, guide, engine, work, update, plan, *, settings=None, cancel_event=None, figure_files=None):
    settings = settings or Settings()
    draft, layout, cards, _ = make_latex(
        work, article, notes, [], header, plan,
        draft=True, settings=settings, figure_files=figure_files,
    )
    (work / "reading-measure.tex").write_text(
        r"\def\EditionMeasureSidebar{" + "\n"
        + "\n".join(layout.command("EditionMeasureCard", str(i), layout.vocab(word))
                    for i, word in enumerate(cards, 1)) + "\n}\n",
        encoding="utf-8",
    )
    tex = work / "article.tex"
    tex.write_text(draft, encoding="utf-8")
    compile_pdf(engine, work, update, cancel_event=cancel_event, draft=True)
    try:
        positions = read_measurements(work / "reading-positions.txt")
        metrics = read_measurements(work / "reading-cards.txt")
        pages, carried = sidebar_pages(cards, positions, metrics)
    except (OSError, ValueError, KeyError) as error:
        raise GenerationError("LaTeX 未能读取词汇栏的试排位置。请重试。") from error

    sidebar_chunks = []
    for page, indices in pages.items():
        if not indices:
            continue
        rendered = "\n".join(
            layout.vocab(cards[index - 1], carried_from=carried.get(index))
            for index in indices
        )
        sidebar_chunks.append(
            r"\expandafter\def\csname EditionSidebar" + str(page) + r"\endcsname{" + "\n" + rendered + "\n}"
        )
    sidebar_source = "\n".join(sidebar_chunks) + "\n"
    (work / "reading-sidebar.tex").write_text(sidebar_source, encoding="utf-8")

    highlights = {index for entries in pages.values() for index in entries}
    selected_cards = [cards[index - 1] for index in sorted(highlights)]
    final, _, _, display_numbers = make_latex(
        work, article, notes, analyses, header, plan,
        guide=guide, highlights=highlights, settings=settings, figure_files=figure_files,
    )
    tex.write_text(final, encoding="utf-8")
    pdf, details = compile_pdf(engine, work, update, cancel_event=cancel_event)
    return pdf, details, final, sidebar_source, selected_cards, display_numbers


def build_pdf(article, notes, analyses, header, engine, work, update, plan=None, *, guide=None, settings=None, cancel_event=None):
    settings = settings or Settings()
    for name in ("main.tex", "reading.sty"):
        shutil.copyfile(TEMPLATE / name, work / name)
    shutil.copyfile(ROOT / "edition.sty", work / "edition.sty")
    figure_files = _write_figures(article, work)
    pw, ph, margin, gap, top, bottom, _ = PAPERS.get(settings.paper, PAPERS["a4"])
    paper_cmd = r"\EditionPaper" + "".join("{" + f"{v:.2f}".rstrip("0").rstrip(".") + "}" for v in (pw, ph, margin, gap, top, bottom))
    document = work / "main.tex"
    document.write_text(document.read_text(encoding="utf-8").replace(
        r"\usepackage{reading}", f"\\usepackage{{reading}}\n\\usepackage{{edition}}\n{paper_cmd}"
    ), encoding="utf-8")
    plan = plan or plan_layout(article)
    try:
        pdf, details, body_src, sidebar_src, selected_cards, display_numbers = compile_edition(
            article, notes, analyses, header, guide, engine, work, update, plan,
            settings=settings, cancel_event=cancel_event, figure_files=figure_files,
        )
    except subprocess.TimeoutExpired:
        raise GenerationError("LaTeX 编译超时，译文已缓存。再次生成同一篇时会直接复用。") from None
    issues = layout_issues(details)
    if issues[1] > 1.5:
        update("compile", review=True)
        revision = adjust_layout(plan, details, body_src, sidebar_src)
        try:
            if revision != plan:
                revised, rev_details, rev_body, _, rev_cards, rev_numbers = compile_edition(
                    article, notes, analyses, header, guide, engine, work, update, revision,
                    settings=settings, cancel_event=cancel_event, figure_files=figure_files,
                )
                revised_issues = layout_issues(rev_details)
                if revised_issues < issues:
                    pdf, details, body_src, selected_cards, display_numbers, issues = (
                        revised, rev_details, rev_body, rev_cards, rev_numbers, revised_issues,
                    )
        except (GenerationError, subprocess.TimeoutExpired):
            pass
    warning_messages = describe_warnings(details)
    extras = {}
    if settings.export_anki:
        extras["anki"] = render_anki_tsv(article, selected_cards).encode("utf-8-sig")
    if settings.export_markdown:
        extras["markdown"] = render_markdown(
            article, notes, analyses, header, guide, selected_cards, display_numbers,
            answer_placement=settings.answer_placement,
        ).encode("utf-8")
    if settings.export_tex:
        extras["tex"] = body_src.encode("utf-8")
    return GenerationResult(
        pdf=pdf,
        warnings=bool(warning_messages),
        warning_messages=warning_messages,
        extras=extras,
    )
