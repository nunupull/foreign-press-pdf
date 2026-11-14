from dataclasses import dataclass, replace
import re
import runpy

from article import Paragraph, english_pos, word_count


COLORS = {
    "main": "AnalysisMain", "blue": "AnalysisBlue", "purple": "AnalysisPurple",
    "green": "AnalysisGreen", "orange": "AnalysisOrange",
}
COLUMNS = {"notes": 96, "balanced": 98, "body": 100}
SPACING = {"compact": (29, 16, 14), "standard": (31.5, 17, 19), "open": (33, 18, 21)}
READING_GROUP_WORDS = 160
READING_GROUP_PARAGRAPHS = 4
GLOSSARY_METADATA = {
    "article", "author", "bloomberg", "bloomberg news", "copyright", "date published", "edition", "financial times",
    "ft", "ft weekend", "last updated", "publication date", "published", "published today", "published yesterday",
    "read more", "sign in", "sign up", "subscribe", "subscription", "the financial times", "the ft",
    "the wall street journal", "updated", "wall street journal", "word count", "wsj",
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
        left, right = word_count(before.text), word_count(after.text)
        if (min(left, right) <= 60 or max(left, right) <= 72) and left + right <= READING_GROUP_WORDS:
            pairs.append(before.id)
    return pairs


def fallback_joins(article):
    joins = []
    for before, after in zip(article.blocks, article.blocks[1:]):
        if not isinstance(before, Paragraph) or not isinstance(after, Paragraph) or before.separate or after.separate:
            continue
        if word_count(before.text) <= 35 and re.match(
            r"(?:This|That|These|Those|It|They|The move|The decision|As a result)\b", after.text,
        ):
            joins.append(before.id)
    return frozenset(joins)


def plan_layout(article, proposal=None):
    words = sum(word_count(p.text) for p in article.paragraphs)
    default = LayoutPlan(join_after=fallback_joins(article),
                         spacing="compact" if words > 1250 else "open" if words < 220 else "standard")
    if not isinstance(proposal, dict):
        return default
    left = proposal.get("join_after")
    proposed = {value for value in left if type(value) is int} if isinstance(left, list) else set()
    valid = proposed.intersection(merge_candidates(article))
    columns, spacing, opening = (proposal.get(field) for field in ("columns", "spacing", "opening"))
    return LayoutPlan(
        frozenset(valid), columns if isinstance(columns, str) and columns in COLUMNS else default.columns,
        spacing if isinstance(spacing, str) and spacing in SPACING else default.spacing,
        opening if opening in ("drop_cap", "plain") else default.opening,
    )


def reading_groups(article, plan):
    group = []
    total = 0
    for block in article.blocks:
        if isinstance(block, str):
            if group:
                yield group
                group = []
                total = 0
            yield block
            continue
        length = word_count(block.text)
        if group and (group[-1].separate or block.separate or group[-1].id not in plan.join_after or
                      len(group) >= READING_GROUP_PARAGRAPHS or total + length > READING_GROUP_WORDS):
            yield group
            group = []
            total = 0
        group.append(block)
        total += length
    if group:
        yield group


def glossary_label(text):
    label = re.sub(r"['’]s\b", "", text.casefold())
    return re.sub(r"\W+", " ", label).strip()


class Layout:
    def __init__(self, importer, metadata):
        template = runpy.run_path(str(importer))
        self.plain = template["plain"]
        self.command = template["command"]
        self.metadata = metadata
        self.cards = []
        self.seen = set()
        self.highlights = None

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

    def annotated(self, source, vocabulary, *, drop_cap=False, draft=False, footnote=False):
        plain, command = self.plain, self.command
        matches = []
        for word in vocabulary:
            key = (glossary_label(word.term), word.definition.casefold())
            if key in self.seen or key[0] in self.metadata or glossary_label(word.surface) in self.metadata:
                continue
            before = r"(?<!\w)" if word.surface[0].isalnum() else ""
            after = r"(?!\w)" if word.surface[-1].isalnum() else ""
            match = re.search(before + re.escape(word.surface) + after, source)
            if match:
                matches.append((match.start(), match.end(), word, key))
        matches.sort(key=lambda item: (item[0], item[0] - item[1], -item[2].importance))

        def position(word, key):
            self.cards.append(word)
            self.seen.add(key)
            return len(self.cards)

        cap = ""
        start = 0
        if drop_cap and (match := re.match(r"[A-Za-z](?=[A-Za-z]{2})", source)):
            start = match.end()
            cap = plain(match[0])
        pieces = []
        cursor = start
        note = max((word for _, _, word, _ in matches if footnote and word.note and word.importance == 5),
                   key=lambda word: word.importance, default=None)
        for left, right, word, key in matches:
            if key in self.seen:
                continue
            index = position(word, key)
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
            if note is word:
                body = self.text_command("Word", word.term) + " " + self.inline_text(word.note)
                pieces.append(command("ReadingFootnote", body))
        pieces.append(plain(source[cursor:]))
        return cap, "".join(pieces)

    def vocab(self, word):
        fields = (word.term, english_pos(word.pos), word.definition_en, word.definition,
                  word.synonym, word.usage, word.example, word.example_zh)
        term, *detail = (self.inline_text(value) for value in fields)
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


    def study_guide(self, guide, display_numbers):
        command, plain = self.command, self.plain
        outline, branches, exercise_prompts, answers = [], [], [], []
        colors = ("ReadingBlue", "ReadingGreen", "EditionOutlineRed", "ReadingAnnex", "ReadingExampleBlue")
        previous = 0
        row = 0
        for color, (label, points) in zip(colors, guide.branches):
            leaves = []
            branch_first = row + 24
            outline.append(self.text_command("EditionOutlineSection", label))
            for point in points:
                start, end = display_numbers[previous + 1], display_numbers[point.end_paragraph]
                reference = f"第 {start} 段" if start == end else f"第 {start} 至 {end} 段"
                outline.append(self.text_command("EditionOutlinePoint", reference, point.summary))
                row += 24
                leaves.append(command("EditionMapLeaf", str(-row), plain(reference), plain(point.label)))
                previous = point.end_paragraph
            branches.append(command("EditionMapBranch", color, str(-(branch_first + row) // 2),
                                    str(-row), str(row - branch_first), plain(label), "".join(leaves)))
        for number, (prompt, cue, answer) in enumerate(guide.exercises, 1):
            exercise_prompts.append(self.text_command("EditionExercise", str(number), prompt, cue))
            answers.append(self.text_command("EditionAnswer", str(number), answer))
        return [
            r"\begin{EditionGuide}",
            r"\EditionGuideHeading",
            command("EditionStudyPanels", "".join(outline), "".join(exercise_prompts), "".join(answers)),
            command("EditionMindMap", str(row + 14), str(-(24 + row) // 2),
                    str(-row), str(row - 24), plain(guide.title), "".join(branches)),
            r"\end{EditionGuide}",
        ]


def sidebar_pages(cards, positions, metrics):
    last_page = positions["end"]
    capacity = metrics[0]
    pages = {page: [] for page in range(1, last_page + 1)}
    by_page = {}
    last_marker_page = 1
    for index in range(1, len(cards) + 1):
        last_marker_page = min(positions.get(index, last_marker_page), last_page)
        by_page.setdefault(last_marker_page, []).append(index)
    carry = []
    for page, entries in pages.items():
        current = by_page.get(page, [])
        candidates = [*carry, *current]
        used = 0
        for index in sorted(candidates, key=lambda i: -cards[i-1].importance):
            if used + metrics[index] <= capacity:
                entries.append(index)
                used += metrics[index]
        selected = set(entries)
        carry = [i for i in current if i not in selected][:10]
        following = by_page.get(page + 1, [])
        if used < capacity * .88 and len(following) >= 6:
            while following and used < capacity * .98 and used + metrics[following[0]] <= capacity:
                index = following.pop(0)
                entries.append(index)
                used += metrics[index]
                if len(following) < 3:
                    break
        entries.sort()
    return pages


def make_latex(work, article, notes, analyses, header, plan=None, *, guide=None, draft=False, highlights=None):
    metadata = GLOSSARY_METADATA | {glossary_label(article.publisher), glossary_label(article.section)}
    layout = Layout(work / "import_article.py", metadata)
    layout.highlights = highlights
    plan = plan or plan_layout(article)
    title_zh, deck_zh = header
    width = COLUMNS[plan.columns]
    output = [
        layout.command("EditionLayout", str(width), *(str(n) for n in SPACING[plan.spacing])),
        layout.text_command("ReadingSetup", article.publisher, article.section, "", "", "", "", ""),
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
    output.extend([
        r"\EditionShortArticle" if sum(word_count(p.text) for p in article.paragraphs) < 170 else "",
        r"\begin{EditionBody}",
        layout.command("EditionBodyHeading", title, layout.plain(title_zh), deck, layout.plain(deck_zh),
                       "lead.png" if cover else "", layout.plain(cover.caption) if cover else ""),
    ])
    display_numbers = {}
    headings = []
    number = 0
    for group in reading_groups(article, plan):
        if isinstance(group, str):
            headings.append(group)
            continue
        number += 1
        for paragraph in group:
            display_numbers[paragraph.id] = number
        drop_cap = (number == 1 and plan.opening == "drop_cap" and not group[0].separate
                    and sum(word_count(p.text) for p in group) >= 25)
        cap = ""
        source = []
        translation = ""
        for index, paragraph in enumerate(group):
            detail = notes[paragraph.id]
            initial, rendered = layout.annotated(paragraph.text, detail.vocabulary,
                                                 drop_cap=drop_cap and index == 0, draft=draft, footnote=index == 0)
            if initial:
                cap = initial
            source.append(rendered)
            if translation and translation[-1] not in "。！？.!?；;”’\"":
                translation += "。"
            translation += detail.translation
        output.extend(layout.text_command("ReadingSubheading", heading) for heading in headings)
        headings.clear()
        output.append(layout.command("ReadingParagraph", cap, " ".join(source)))
        output.append(layout.text_command("ReadingTranslation", translation))
    output.append(r"\end{EditionBody}")
    if guide and not draft:
        output.extend(layout.study_guide(guide, display_numbers))
    if analyses and not draft:
        output.append(r"\begin{ReadingAnalysis}")
        for item in analyses:
            output.extend(layout.analysis(replace(item, id=display_numbers[item.id])))
        output.append(r"\end{ReadingAnalysis}")
    return "\n".join(output) + "\n", layout, layout.cards
