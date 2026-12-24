"""Reading-group layout planning, sidebar pagination, and LaTeX rendering."""

from dataclasses import dataclass, replace
import math
import re

from article import Figure, Paragraph, english_pos, word_count
from settings import Settings
from texutil import command as tex_command, plain as tex_plain


COLORS = {
    "main": "AnalysisMain",
    "blue": "AnalysisBlue",
    "purple": "AnalysisPurple",
    "green": "AnalysisGreen",
    "orange": "AnalysisOrange",
}

# Paper geometry: (width_mm, height_mm, margin_lr_mm, gap_mm, top_mm, bottom_mm, font_delta_bp)
PAPERS = {
    "a4": (210.0, 297.0, 13.0, 3.0, 19.5, 16.0, 0.0),
    "b5": (176.0, 250.0, 10.0, 2.5, 17.0, 14.0, -0.6),
    "tablet": (195.0, 260.0, 11.0, 3.0, 18.0, 14.5, -0.3),
}

# Column share ratios for body column (wide enough swing so auto-adjust actually resolves overflow).
COLUMN_RATIOS = {
    "notes": 0.49,
    "balanced": 0.545,
    "body": 0.595,
}
# Kept for backwards-compatible inspection (A4 mm values).
COLUMNS = {name: round((210.0 - 26.0 - 3.0) * ratio, 1) for name, ratio in COLUMN_RATIOS.items()}

# Density presets: (en_size, en_weight, zh_size, zh_weight, spacing_map)
# spacing_map: {spacing: (en_lead, zh_lead, para_gap)}
DENSITIES = {
    "annotate": (11.6, "bold", 8.9, "bold", {
        "compact": (26.5, 15.0, 13.0),
        "standard": (29.5, 16.5, 17.5),
        "open": (31.5, 17.5, 20.0),
    }),
    "standard": (10.6, "regular", 8.6, "regular", {
        "compact": (16.5, 13.0, 10.0),
        "standard": (18.5, 14.5, 13.0),
        "open": (20.0, 15.5, 15.5),
    }),
    "compact": (9.8, "regular", 8.2, "regular", {
        "compact": (13.8, 11.8, 8.0),
        "standard": (14.8, 12.6, 9.8),
        "open": (16.0, 13.5, 11.5),
    }),
}

READING_GROUP_WORDS = 160
READING_GROUP_PARAGRAPHS = 4
MAX_CARRY_PER_PAGE = 2
MIN_CARRY_IMPORTANCE = 4

GLOSSARY_METADATA = {
    "article", "author", "bloomberg", "bloomberg news", "copyright", "date published", "edition", "financial times",
    "ft", "ft weekend", "last updated", "publication date", "published", "published today", "published yesterday",
    "read more", "sign in", "sign up", "subscribe", "subscription", "the financial times", "the ft",
    "the wall street journal", "updated", "wall street journal", "word count", "wsj", "the economist",
    "the new york times", "the guardian", "the atlantic", "the new yorker", "reuters",
}

IPA_TEXT = re.compile(
    r"/[A-Za-z\u0250-\u02ff .-]*[\u0250-\u02ff][A-Za-z\u0250-\u02ff .-]*/"
    r"|[\u0250-\u02ff]+"
)


@dataclass(frozen=True)
class LayoutPlan:
    join_after: frozenset[int] = frozenset()
    columns: str = "balanced"
    spacing: str = "standard"
    opening: str = "drop_cap"


@dataclass(frozen=True)
class OutlinePoint:
    end_paragraph: int
    label: str
    summary: str


@dataclass(frozen=True)
class StudyGuide:
    title: str
    branches: list[tuple[str, list[OutlinePoint]]]
    exercises: list[tuple[str, str, str]]


def merge_candidates(article):
    pairs = []
    for before, after in zip(article.blocks, article.blocks[1:]):
        if not isinstance(before, Paragraph) or not isinstance(after, Paragraph) or before.separate or after.separate:
            continue
        if before.kind != "paragraph" or after.kind != "paragraph":
            continue
        left, right = word_count(before.text), word_count(after.text)
        if (min(left, right) <= 60 or max(left, right) <= 72) and left + right <= READING_GROUP_WORDS:
            pairs.append(before.id)
    return pairs


def fallback_joins(article):
    joins = []
    for before, after in zip(article.blocks, article.blocks[1:]):
        if not isinstance(before, Paragraph) or not isinstance(after, Paragraph) or before.separate or after.separate:
            continue
        if before.kind != "paragraph" or after.kind != "paragraph":
            continue
        if word_count(before.text) <= 35 and re.match(
            r"(?:This|That|These|Those|It|They|The move|The decision|As a result)\b", after.text,
        ):
            joins.append(before.id)
    return frozenset(joins)


def plan_layout(article, proposal=None):
    words = sum(word_count(p.text) for p in article.paragraphs)
    default = LayoutPlan(
        join_after=fallback_joins(article),
        spacing="compact" if words > 1250 else "open" if words < 220 else "standard",
    )
    if not isinstance(proposal, dict):
        return default
    left = proposal.get("join_after")
    proposed = {value for value in left if type(value) is int} if isinstance(left, list) else set()
    valid = proposed.intersection(merge_candidates(article))
    columns, spacing, opening = (proposal.get(field) for field in ("columns", "spacing", "opening"))
    return LayoutPlan(
        frozenset(valid),
        columns if isinstance(columns, str) and columns in COLUMN_RATIOS else default.columns,
        spacing if isinstance(spacing, str) and spacing in ("compact", "standard", "open") else default.spacing,
        opening if opening in ("drop_cap", "plain") else default.opening,
    )


def reading_groups(article, plan):
    group = []
    total = 0
    for block in article.blocks:
        if isinstance(block, (str, Figure)):
            if group:
                yield group
                group = []
                total = 0
            yield block
            continue
        length = word_count(block.text)
        if group and (
            group[-1].separate
            or block.separate
            or group[-1].kind != "paragraph"
            or block.kind != "paragraph"
            or group[-1].id not in plan.join_after
            or len(group) >= READING_GROUP_PARAGRAPHS
            or total + length > READING_GROUP_WORDS
        ):
            yield group
            group = []
            total = 0
        group.append(block)
        total += length
    if group:
        yield group


def _is_word_char(ch):
    return ch.isalnum() or ch == "_"


def _find_surface_span(source, surface):
    """Find verbatim surface in source respecting word boundaries without per-word regex compilation."""
    if not surface:
        return None
    check_left = surface[0].isalnum()
    check_right = surface[-1].isalnum()
    n = len(surface)
    limit = len(source)
    start = 0
    while True:
        idx = source.find(surface, start)
        if idx == -1:
            return None
        end = idx + n
        left_ok = not check_left or idx == 0 or not _is_word_char(source[idx - 1])
        right_ok = not check_right or end == limit or not _is_word_char(source[end])
        if left_ok and right_ok:
            return idx, end
        start = idx + 1


def glossary_label(text):
    label = re.sub(r"['’]s\b", "", text.casefold())
    return re.sub(r"\W+", " ", label).strip()


class Layout:
    def __init__(self, metadata, *, settings=None):
        self.plain = tex_plain
        self.command = tex_command
        self.metadata = metadata
        self.settings = settings or Settings()
        self.cards = []
        self.seen_terms = {}  # lemma -> list of (pos, def_cf)
        self.highlights = None

    def _is_duplicate(self, word):
        lemma = glossary_label(word.term)
        surf = glossary_label(word.surface)
        if not lemma or lemma in self.metadata or surf in self.metadata:
            return True
        prior = self.seen_terms.get(lemma)
        if not prior:
            return False
        pos = english_pos(word.pos)
        # Allow a second card for the exact same lemma only when part of speech clearly differs.
        for prev_pos, prev_def in prior:
            if not pos or not prev_pos or pos == prev_pos:
                return True
            if prev_def == word.definition.casefold():
                return True
        return False

    def _record_term(self, word):
        lemma = glossary_label(word.term)
        self.seen_terms.setdefault(lemma, []).append((english_pos(word.pos), word.definition.casefold()))

    def text_command(self, name, *args):
        return self.command(name, *(self.inline_text(value) for value in args))

    def inline_text(self, value):
        parts = []
        start = 0
        for match in IPA_TEXT.finditer(value):
            parts.append(self.plain(value[start:match.start()]))
            parts.append(self.command("IPA", self.plain(match[0])))
            start = match.end()
        parts.append(self.plain(value[start:]))
        return "".join(parts)

    def annotated(self, source, vocabulary, *, drop_cap=False, draft=False, allow_footnote=False):
        """Render annotated inline text and return (drop_cap_tex, body_tex, footnote_emitted)."""
        plain, command = self.plain, self.command
        matches = []
        for word in vocabulary:
            if self._is_duplicate(word):
                continue
            span = _find_surface_span(source, word.surface)
            if span is not None:
                matches.append((span[0], span[1], word))
        matches.sort(key=lambda item: (item[0], item[0] - item[1], -item[2].importance))

        cap = ""
        start = 0
        if drop_cap and (match := re.match(r"[A-Za-z](?=[A-Za-z]{2})", source)):
            start = match.end()
            cap = plain(match[0])

        pieces = []
        cursor = start
        footnote_emitted = False
        best_note_word = None
        if allow_footnote:
            # Prefer a note belonging to a high-importance entry that will actually be kept.
            candidates = []
            for left, right, word in matches:
                if word.note and word.importance >= 4:
                    candidates.append(word)
            if candidates:
                best_note_word = max(candidates, key=lambda w: w.importance)

        for left, right, word in matches:
            if self._is_duplicate(word):
                continue
            self.cards.append(word)
            self._record_term(word)
            index = len(self.cards)
            marker = command("EditionMark", str(index)) if draft else ""
            highlight = self.highlights is None or index in self.highlights
            if left < cursor and not (left == 0 and cursor == start):
                pieces.append(marker)
                continue
            if left == 0 and cap and highlight:
                cap = command("textcolor", "ReadingRed", cap)
            left = max(left, cursor)
            term = self.text_command("EditionKeyword" if highlight else "EditionUnmarkedKeyword", source[left:right])
            pieces.extend((plain(source[cursor:left]), marker, term))
            cursor = right
            if allow_footnote and not footnote_emitted and word.note and highlight and (
                word is best_note_word or (self.highlights is not None and word.importance >= 4)
            ):
                body = self.text_command("Word", word.term) + " " + self.inline_text(word.note)
                pieces.append(command("ReadingFootnote", body))
                footnote_emitted = True
        pieces.append(plain(source[cursor:]))
        return cap, "".join(pieces), footnote_emitted

    def vocab(self, word, *, carried_from=None):
        badge = f"P{carried_from}" if carried_from is not None else ""
        def_en = word.definition_en if self.settings.show_en_definition else ""
        fields = (
            word.term, english_pos(word.pos), def_en, word.definition,
            word.synonym, word.usage, word.example, word.example_zh,
        )
        term, *detail = (self.inline_text(value) for value in fields)
        if badge:
            return self.command("EditionSetBadge", self.plain(badge)) + self.command(
                "EditionVocab", term, self.plain(word.ipa), *detail
            )
        return self.command("EditionVocab", term, self.plain(word.ipa), *detail)

    def analysis(self, item):
        parts = []
        for kind, text in item.segments:
            if kind not in COLORS or not text.strip():
                parts.append(self.plain(text))
                continue
            value = text.strip()
            if text[0].isspace():
                parts.append(" ")
            parts.append(self.text_command(COLORS[kind], value))
            if text[-1].isspace():
                parts.append(" ")
        output = [
            self.command("AnalysisSentence", str(item.id), "".join(parts)),
            self.text_command("AnalysisContext", item.context),
            self.text_command("AnalysisPoint", item.core),
        ]
        output.extend(self.text_command("AnalysisDetail", detail) for detail in item.details)
        output.append(self.text_command("AnalysisMeaning", item.meaning))
        return output

    def render_answers(self, guide):
        return "".join(
            self.text_command("EditionAnswer", str(number), answer)
            for number, (_, _, answer) in enumerate(guide.exercises, 1)
        )

    def study_guide(self, guide, display_numbers):
        command, plain = self.command, self.plain
        outline, measures, nodes, edges, exercise_prompts = [], [], [], [], []
        colors = ("MapBlue", "MapTeal", "MapRed", "MapAmber", "MapPlum")
        previous = 0
        leaf_index = 0
        prev_branch_last = None
        prev_branch_id = None
        last_branch_id = "b1"
        for b_idx, (color, (label, points)) in enumerate(zip(colors, guide.branches), 1):
            branch_id = f"b{b_idx}"
            last_branch_id = branch_id
            outline.append(self.text_command("EditionOutlineSection", label))
            measures.append(command("EditionMapMeasureBranch", plain(label)))
            first_leaf = None
            last_leaf = None
            branch_leaf_ids = []
            for p_idx, point in enumerate(points):
                leaf_index += 1
                leaf_id = f"l{leaf_index}"
                if first_leaf is None:
                    first_leaf = leaf_id
                last_leaf = leaf_id
                branch_leaf_ids.append(leaf_id)
                start, end = display_numbers[previous + 1], display_numbers[point.end_paragraph]
                reference = f"第 {start} 段" if start == end else f"第 {start} 至 {end} 段"
                badge = f"P{start}" if start == end else f"P{start}--{end}"
                outline.append(self.text_command("EditionOutlinePoint", reference, point.summary))
                measures.append(command("EditionMapMeasureLeaf", plain(point.label)))
                if p_idx == 0:
                    if prev_branch_last is None:
                        pos_spec = "at (map-leaf-x)"
                    else:
                        coord = f"map-y-{b_idx}"
                        nodes.append(command("EditionMapNextY", coord, prev_branch_last, prev_branch_id))
                        pos_spec = f"at (map-leaf-x |- {coord})"
                else:
                    pos_spec = f"at ($(l{leaf_index - 1}.south west)-(0,4.8pt)$)"
                nodes.append(command("EditionMapLeafNode", leaf_id, color, badge, plain(point.label), pos_spec))
                previous = point.end_paragraph
            nodes.append(command("EditionMapBranchNode", branch_id, color, plain(label), first_leaf, last_leaf))
            edges.append(command("EditionMapCurve", "root.east", f"{branch_id}.west", f"{color}!72", "1.45pt"))
            for lid in branch_leaf_ids:
                edges.append(command("EditionMapCurve", f"{branch_id}.east", f"{lid}.west", f"{color}!56", "0.95pt"))
            edges.append(f"\\fill[{color}!82] ({branch_id}.west) circle (1.35pt);")
            edges.append(f"\\fill[{color}!82] ({branch_id}.east) circle (1.9pt);\\fill[white] ({branch_id}.east) circle (0.8pt);")
            prev_branch_last = last_leaf
            prev_branch_id = branch_id

        placement = self.settings.answer_placement
        show_lines = placement != "inline"
        for number, (prompt, cue, _) in enumerate(guide.exercises, 1):
            exercise_prompts.append(command(
                "EditionExercise", str(number), self.inline_text(prompt), self.inline_text(cue),
                "1" if show_lines else "0",
            ))
        inline_answers = self.render_answers(guide) if placement == "inline" else ""
        exercise_title = "写作练习\\enspace 汉译英" + ("，二选一" if len(guide.exercises) == 2 else "")
        return [
            r"\begin{EditionGuide}",
            r"\pdfbookmark[1]{全文复盘}{sec:guide}",
            r"\EditionGuideHeading",
            command(
                "EditionStudyPanels",
                "".join(outline),
                exercise_title,
                "".join(exercise_prompts),
                inline_answers,
                "1" if placement == "end" else "0",
            ),
            command(
                "EditionMindMap",
                plain(guide.title),
                "".join(measures),
                "\n".join(nodes),
                "\n".join(edges),
                last_branch_id,
            ),
            r"\end{EditionGuide}",
        ]


def sidebar_pages(cards, positions, metrics):
    """Assign measured vocabulary cards to pages while keeping every page anchored to its own words.

    Current-page cards always pack first (by descending importance). At most MAX_CARRY_PER_PAGE
    high-importance cards that did not fit on page p-1 may spill onto page p if spare height remains,
    and they never cascade further or displace page p's own vocabulary.

    Returns (pages_dict, carried_map) where carried_map[card_index] = original_page.
    """
    last_page = positions["end"]
    capacity = metrics[0]
    pages = {page: [] for page in range(1, last_page + 1)}
    by_page = {}
    origin = {}
    last_marker_page = 1
    for index in range(1, len(cards) + 1):
        last_marker_page = min(positions.get(index, last_marker_page), last_page)
        origin[index] = last_marker_page
        by_page.setdefault(last_marker_page, []).append(index)

    carry = []
    carried_map = {}
    for page in range(1, last_page + 1):
        current = by_page.get(page, [])
        chosen_current = []
        used = 0
        for index in sorted(current, key=lambda i: (-cards[i - 1].importance, i)):
            height = metrics[index]
            if used + height <= capacity:
                chosen_current.append(index)
                used += height
        selected_current = set(chosen_current)

        chosen_carry = []
        if carry and used < capacity * 0.92:
            for index in sorted(carry, key=lambda i: (-cards[i - 1].importance, i)):
                if len(chosen_carry) >= MAX_CARRY_PER_PAGE:
                    break
                height = metrics[index]
                if used + height <= capacity:
                    chosen_carry.append(index)
                    carried_map[index] = origin[index]
                    used += height

        chosen_carry.sort()
        chosen_current.sort()
        pages[page] = [*chosen_carry, *chosen_current]

        # Only single-hop high-importance overflow is eligible for the immediately following page.
        carry = [
            i for i in current
            if i not in selected_current and cards[i - 1].importance >= MIN_CARRY_IMPORTANCE
        ][:MAX_CARRY_PER_PAGE * 2]

    return pages, carried_map


def _fmt(num):
    return f"{num:.2f}".rstrip("0").rstrip(".")


def make_latex(work, article, notes, analyses, header, plan=None, *, guide=None, draft=False,
               highlights=None, settings=None, figure_files=None):
    settings = settings or Settings()
    figure_files = figure_files or {}
    metadata = GLOSSARY_METADATA | {glossary_label(article.publisher), glossary_label(article.section)}
    layout = Layout(metadata, settings=settings)
    layout.highlights = highlights
    plan = plan or plan_layout(article)
    title_zh, deck_zh = header

    pw, ph, margin, gap, top, bottom, delta = PAPERS.get(settings.paper, PAPERS["a4"])
    content_width = pw - 2 * margin - gap
    ratio = COLUMN_RATIOS.get(plan.columns, COLUMN_RATIOS["balanced"])
    body_width = content_width * ratio
    sidebar_width = content_width - body_width

    en_size, en_weight, zh_size, zh_weight, spacing_map = DENSITIES.get(settings.density, DENSITIES["annotate"])
    en_lead, zh_lead, para_gap = spacing_map.get(plan.spacing, spacing_map["standard"])
    en_size = max(8.5, en_size + delta)
    zh_size = max(7.6, zh_size + delta * 0.5)
    en_lead = max(en_size + 2.5, en_lead + delta * 1.4)
    zh_lead = max(zh_size + 2.5, zh_lead + delta * 0.8)

    total_words = article.total_words
    read_mins = max(1, math.ceil(total_words / 200))
    byline_parts = []
    if article.author:
        byline_parts.append(f"By {article.author}")
    if total_words:
        byline_parts.append(f"{total_words:,} words")
        byline_parts.append(f"约 {read_mins} 分钟")
    byline_tex = r"\EditionDot ".join(layout.plain(part) for part in byline_parts)
    right_header_tex = r"\EditionDot ".join(
        layout.plain(part) for part in (article.section, article.date) if part
    )

    output = [
        layout.command("EditionPaper", *(_fmt(v) for v in (pw, ph, margin, gap, top, bottom))),
        layout.command(
            "EditionLayout",
            *(_fmt(v) for v in (body_width, sidebar_width, en_size, en_lead, zh_size, zh_lead, para_gap)),
            en_weight,
            zh_weight,
        ),
        layout.command(
            "ReadingSetup", layout.plain(article.publisher), right_header_tex,
            layout.plain(article.date), "", "", str(total_words), "",
        ),
        layout.command("hypersetup", "pdftitle={" + layout.plain(article.title) + "}"),
    ]
    if draft:
        output.extend((r"\EditionStartMeasurements", r"\input{reading-measure.tex}"))
    else:
        output.append(r"\input{reading-sidebar.tex}")
    if article.url:
        output.extend([
            r"\begingroup",
            r"\catcode35=12\catcode36=12\catcode37=12\catcode38=12\catcode95=12\catcode126=12\relax",
            r"\gdef\EditionLinkedSource{\ifnum\value{page}=1\relax\href{" + article.url +
            r"}{\ReadingSource}\else\ReadingSource\fi}",
            r"\endgroup",
        ])

    title = layout.annotated(article.title, notes[-1].vocabulary if -1 in notes else [], draft=draft)[1]
    deck = layout.annotated(article.deck, notes[0].vocabulary if 0 in notes else [], draft=draft)[1]
    cover = article.figure
    lead_file = figure_files.get("lead", f"lead.{cover.ext}" if cover else "")
    output.extend([
        r"\EditionShortArticle" if total_words < 170 else "",
        r"\begin{EditionBody}",
        r"\pdfbookmark[1]{正文}{sec:body}",
        layout.command(
            "EditionBodyHeading",
            title,
            layout.plain(title_zh) if settings.show_translation else "",
            deck,
            layout.plain(deck_zh) if settings.show_translation else "",
            byline_tex,
            lead_file if cover else "",
            layout.plain(cover.caption) if cover else "",
        ),
    ])

    display_numbers = {}
    headings = []
    number = 0
    sub_count = 0
    for group in reading_groups(article, plan):
        if isinstance(group, str):
            headings.append(group)
            continue
        if isinstance(group, Figure):
            fig_file = figure_files.get(id(group), "")
            if fig_file:
                output.append(layout.command("EditionInlineFigure", fig_file, layout.plain(group.caption)))
            continue
        number += 1
        for paragraph in group:
            display_numbers[paragraph.id] = number
        first_kind = group[0].kind
        drop_cap = (
            number == 1
            and first_kind == "paragraph"
            and plan.opening == "drop_cap"
            and not group[0].separate
            and sum(word_count(p.text) for p in group) >= 25
        )
        cap = ""
        source = []
        translation = ""
        group_has_footnote = False
        for index, paragraph in enumerate(group):
            detail = notes[paragraph.id]
            initial, rendered, emitted_fn = layout.annotated(
                paragraph.text,
                detail.vocabulary,
                drop_cap=drop_cap and index == 0,
                draft=draft,
                allow_footnote=not group_has_footnote,
            )
            if emitted_fn:
                group_has_footnote = True
            if initial:
                cap = initial
            source.append(rendered)
            if settings.show_translation and detail.translation:
                if translation and translation[-1] not in "。！？.!?；;”’\"":
                    translation += "。"
                translation += detail.translation
        for heading in headings:
            sub_count += 1
            if not draft:
                output.append(layout.command("pdfbookmark[2]", layout.plain(heading), f"sec:sub-{sub_count}"))
            output.append(layout.text_command("ReadingSubheading", heading))
        headings.clear()
        joined_source = " ".join(source)
        if first_kind == "quote":
            output.append(layout.command("EditionQuote", joined_source))
        elif first_kind == "list_item":
            raw_bullet = group[0].bullet or "•"
            bullet_tex = r"\textbullet" if raw_bullet == "•" else layout.plain(raw_bullet)
            output.append(layout.command("EditionListItem", bullet_tex, joined_source))
        else:
            output.append(layout.command("ReadingParagraph", cap, joined_source))
        if settings.show_translation and translation:
            output.append(layout.text_command("ReadingTranslation", translation))
    has_guide = bool(guide and not draft)
    has_analysis = bool(analyses and not draft)
    has_standalone_answers = bool(
        has_guide and not has_analysis and settings.answer_placement == "end" and guide.exercises
    )
    if not draft and not has_guide and not has_analysis:
        output.append(r"\label{EditionLastPage}")
    output.append(r"\end{EditionBody}")

    end_answers = ""
    if has_guide:
        guide_lines = layout.study_guide(guide, display_numbers)
        if not has_analysis and not has_standalone_answers:
            guide_lines.insert(-1, r"\label{EditionLastPage}")
        output.extend(guide_lines)
        if settings.answer_placement == "end" and guide.exercises:
            end_answers = layout.render_answers(guide)
    if has_analysis:
        output.append(r"\begin{ReadingAnalysis}")
        output.append(r"\pdfbookmark[1]{长难句解析}{sec:analysis}")
        output.append(r"\EditionAnalysisLegend")
        for item in analyses:
            output.extend(layout.analysis(replace(item, id=display_numbers[item.id])))
        if end_answers:
            output.append(layout.command("EditionEndAnswers", end_answers))
            end_answers = ""
        output.append(r"\label{EditionLastPage}")
        output.append(r"\end{ReadingAnalysis}")
    if end_answers and not draft:
        output.extend([
            r"\clearpage",
            r"\begin{EditionGuide}",
            r"\pdfbookmark[1]{参考译文}{sec:answers}",
            layout.command("EditionEndAnswers", end_answers),
            r"\label{EditionLastPage}",
            r"\end{EditionGuide}",
        ])
    return "\n".join(line for line in output if line is not None) + "\n", layout, layout.cards, display_numbers
