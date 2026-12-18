"""Data models and payload validation for extracted articles."""

import base64
from dataclasses import dataclass
from datetime import date
import re
from urllib.parse import quote, urlsplit


MAX_IMAGE_BASE64 = 750_000
MAX_IMAGE_DIM = 1800
MAX_INLINE_FIGURES = 3
MAX_BLOCKS = 360
MAX_TEXT_CHARS = 65_000


@dataclass
class Paragraph:
    id: int
    text: str
    separate: bool = False
    kind: str = "paragraph"  # "paragraph" | "quote" | "list_item"
    bullet: str = ""


@dataclass
class Figure:
    data: bytes
    caption: str
    ext: str = "png"  # "png" | "jpg"

    @property
    def png(self):
        """Backwards-compatible alias for raw image bytes."""
        return self.data


@dataclass
class Article:
    title: str
    deck: str
    publisher: str
    section: str
    date: str
    blocks: list[str | Paragraph | Figure]
    url: str = ""
    figure: Figure | None = None
    author: str = ""

    @property
    def paragraphs(self):
        return [block for block in self.blocks if isinstance(block, Paragraph)]

    @property
    def total_words(self):
        return sum(word_count(p.text) for p in self.paragraphs)


@dataclass
class Vocabulary:
    surface: str
    term: str
    ipa: str
    pos: str
    definition: str
    synonym: str
    example: str
    example_zh: str
    note: str
    definition_en: str = ""
    importance: int = 3
    usage: str = ""


@dataclass
class Notes:
    translation: str
    vocabulary: list[Vocabulary]


@dataclass
class Analysis:
    id: int
    segments: list[tuple[str, str]]
    context: str
    core: str
    details: list[str]
    meaning: str
    importance: int


def clean(text):
    if not isinstance(text, str):
        return ""
    return " ".join(text.split())


def word_count(text):
    return len(re.findall(r"[A-Za-z0-9]+(?:[’'-][A-Za-z0-9]+)*", text))


def _png_dimensions(raw):
    if len(raw) < 33 or raw[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR":
        return None
    if not raw.endswith(b"\x00\x00\x00\x00IEND\xaeB\x60\x82"):
        return None
    width = int.from_bytes(raw[16:20], "big")
    height = int.from_bytes(raw[20:24], "big")
    return width, height


def _jpeg_dimensions(raw):
    if len(raw) < 4 or raw[:2] != b"\xff\xd8":
        return None
    # Allow a trailing newline/null padding? No, require clean EOI marker at the end.
    if not raw.endswith(b"\xff\xd9"):
        return None
    sof_markers = {
        0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
        0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF,
    }
    pos = 2
    size = len(raw)
    while pos + 1 < size:
        if raw[pos] != 0xFF:
            return None
        while pos < size and raw[pos] == 0xFF:
            pos += 1
        if pos >= size:
            return None
        marker = raw[pos]
        pos += 1
        if marker in (0xD8, 0xD9, 0x01) or 0xD0 <= marker <= 0xD7:
            continue
        if marker == 0xDA:  # Start of Scan before SOF -> invalid
            return None
        if pos + 2 > size:
            return None
        length = int.from_bytes(raw[pos:pos + 2], "big")
        if length < 2 or pos + length > size:
            return None
        if marker in sof_markers:
            if length < 7:
                return None
            height = int.from_bytes(raw[pos + 3:pos + 5], "big")
            width = int.from_bytes(raw[pos + 5:pos + 7], "big")
            return width, height
        pos += length
    return None


def read_figure(value):
    if not isinstance(value, dict):
        return None
    encoded = value.get("data") if isinstance(value.get("data"), str) else value.get("png")
    if not isinstance(encoded, str) or not encoded or len(encoded) > MAX_IMAGE_BASE64:
        return None
    mime = clean(value.get("mime")).lower()
    if mime and mime not in {"image/png", "image/jpeg", "image/jpg"}:
        return None
    try:
        raw = base64.b64decode(encoded, validate=True)
    except ValueError:
        return None
    dims = _png_dimensions(raw)
    ext = "png"
    if dims is None:
        dims = _jpeg_dimensions(raw)
        ext = "jpg"
    if dims is None:
        return None
    if mime == "image/png" and ext != "png":
        return None
    if mime in {"image/jpeg", "image/jpg"} and ext != "jpg":
        return None
    width, height = dims
    if not (1 <= width <= MAX_IMAGE_DIM and 1 <= height <= MAX_IMAGE_DIM):
        return None
    return Figure(raw, clean(value.get("caption"))[:240], ext)


POS_ALIASES = {
    "noun": "n.", "n": "n.", "名词": "n.", "专有名词": "n.", "proper noun": "n.",
    "复数名词": "n.", "可数名词": "n.", "不可数名词": "n.", "noun phrase": "n. phr.",
    "n. phr": "n. phr.", "n phr": "n. phr.",
    "verb": "v.", "v": "v.", "动词": "v.", "及物动词": "v.", "不及物动词": "v.",
    "modal verb": "v.", "modal v": "v.", "auxiliary verb": "v.",
    "adjective": "adj.", "adj": "adj.", "形容词": "adj.",
    "adverb": "adv.", "adv": "adv.", "副词": "adv.",
    "preposition": "prep.", "prep": "prep.", "介词": "prep.",
    "prepositional phrase": "prep. phr.", "prep. phr": "prep. phr.",
    "conjunction": "conj.", "conj": "conj.", "连词": "conj.",
    "determiner": "det.", "det": "det.", "限定词": "det.",
    "pronoun": "pron.", "pron": "pron.", "代词": "pron.",
    "interjection": "interj.", "interj": "interj.", "感叹词": "interj.",
    "phrasal verb": "phr. v.", "phr. v": "phr. v.", "phr v": "phr. v.", "短语动词": "phr. v.",
    "verb phrase": "v. phr.", "v. phr": "v. phr.",
    "phrase": "phr.", "phr": "phr.", "短语": "phr.",
    "idiom": "idiom", "习语": "idiom",
}


def english_pos(value):
    value = re.sub(r"\s*\[[^\]]+\]\s*$", "", clean(value).casefold()).rstrip(".")
    return POS_ALIASES.get(value, "")


DATE_LABEL = re.compile(
    r"(?:(?:originally|first|last)\s+)?(?:published|updated)\s*"
    r"(?:yesterday|today|\d+\s*(?:seconds?|minutes?|hours?|days?|weeks?)\s*ago|"
    r"(?:on\s*)?(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\w{3,9}\s+\d{1,2}(?:,\s*\d{4})?|"
    r"\d{1,2}\s+\w{3,9}(?:\s+\d{4})?))(?:\s+(?:at\s+)?\d{1,2}:\d{2}(?:\s+[A-Z]{2,4})?)?[.!]?",
    re.IGNORECASE,
)
PROMO = re.compile(
    r"^(?:find out about our latest stories first\b|experience the (?:FT|Financial Times) come to life\b|"
    r"follow (?:the )?FT Weekend (?:on|for)\b|sign up (?:to receive|for) (?:our|the) .{0,100}\bnewsletter\b|"
    r"copyright\s*©|appeared in the .{1,80} print edition\b|"
    r"for more coverage of .{1,80},? subscribe\b|listen to this story\b|enjoy more audio and podcasts\b)",
    re.IGNORECASE,
)
FT_BYLINE = re.compile(
    r"[\w.’'-]+(?: [\w.’'-]+){1,4} is (?:the )?(?:FT|Financial Times)(?:[’']\s*s)? "
    r"[\w ,&'-]{0,75}\b(?:bureau chief|correspondent|editor|reporter|columnist)[.!]?",
    re.IGNORECASE,
)
KNOWN_PUBLISHERS = {
    "ft.com": "Financial Times",
    "bloomberg.com": "Bloomberg",
    "wsj.com": "The Wall Street Journal",
    "economist.com": "The Economist",
    "nytimes.com": "The New York Times",
    "theatlantic.com": "The Atlantic",
    "newyorker.com": "The New Yorker",
    "theguardian.com": "The Guardian",
    "reuters.com": "Reuters",
    "nature.com": "Nature",
    "scientificamerican.com": "Scientific American",
    "hbr.org": "Harvard Business Review",
    "technologyreview.com": "MIT Technology Review",
    "bbc.com": "BBC",
    "bbc.co.uk": "BBC",
}


def read_article(payload):
    if not isinstance(payload, dict):
        raise ValueError("没有收到正文。请从浏览器重新生成。")
    raw_url = payload.get("url")
    source_url = ""
    host = ""
    if raw_url is not None and raw_url != "":
        if not isinstance(raw_url, str) or len(raw_url) > 4096 or re.search(r"[\x00-\x20\x7f\\]", raw_url):
            raise ValueError("原文链接无效。请从已打开的文章网页重新生成。")
        try:
            url = urlsplit(raw_url)
            host = url.hostname or ""
            url.port
        except ValueError:
            raise ValueError("原文链接无效。请从已打开的文章网页重新生成。") from None
        if url.scheme not in {"http", "https"} or not host or url.username is not None:
            raise ValueError("原文链接无效。请从已打开的文章网页重新生成。")
        source_url = quote(url.geturl(), safe=":/?[]@$&=+,;._~!%*#-")
    elif not payload.get("manual"):
        raise ValueError("原文链接无效。请从已打开的文章网页重新生成。")

    publisher = next(
        (name for domain, name in KNOWN_PUBLISHERS.items() if host == domain or host.endswith("." + domain)),
        None,
    )
    publisher = publisher or clean(payload.get("publisher")) or (host.removeprefix("www.") if host else "自选文章")
    title = clean(payload.get("title"))
    if not title or len(title) > 500:
        raise ValueError("文章标题缺失或过长。")
    deck = clean(payload.get("deck"))
    author = clean(payload.get("author"))[:120]
    author = re.sub(r"^by\s+", "", author, flags=re.IGNORECASE).strip()

    raw = payload.get("blocks")
    if not isinstance(raw, list) or len(raw) > MAX_BLOCKS:
        raise ValueError("文章段落过多或格式无效。")

    blocks = []
    size = 0
    number = 0
    words = 0
    inline_figures = 0
    for block in raw:
        if not isinstance(block, dict):
            raise ValueError("正文格式无效。")
        kind = block.get("type")
        if kind == "figure":
            if inline_figures < MAX_INLINE_FIGURES:
                fig = read_figure(block)
                if fig is not None:
                    blocks.append(fig)
                    inline_figures += 1
            continue
        if kind not in {"heading", "paragraph", "quote", "list_item"}:
            raise ValueError("正文格式无效。")
        text = clean(block.get("text"))
        size += len(text)
        if not text:
            continue
        author_bio = publisher == "Financial Times" and FT_BYLINE.fullmatch(text)
        if text in {title, deck} or DATE_LABEL.fullmatch(text) or PROMO.match(text) or author_bio:
            continue
        if kind == "heading":
            blocks.append(text)
        else:
            number += 1
            words += word_count(text)
            separate = (
                kind in {"quote", "list_item"}
                or block.get("keepSeparate") is True
                or text.startswith(("“", '"', "‘"))
            )
            bullet = clean(block.get("bullet"))[:8] if kind == "list_item" else ""
            blocks.append(Paragraph(number, text, separate, kind, bullet))

    if size > MAX_TEXT_CHARS:
        raise ValueError("文章超过 65,000 字符，无法在一次任务中生成完整讲义。")
    if words < 60 or number == 0:
        raise ValueError("没有读到足够的英文正文。请确认文章已经展开（至少约 60 个英文词）。")
    stamp = clean(payload.get("date"))
    try:
        stamp = date.fromisoformat(stamp).isoformat() if re.fullmatch(r"\d{4}-\d\d-\d\d", stamp) else ""
    except ValueError:
        stamp = ""
    return Article(
        title=title,
        deck=deck[:900],
        publisher=publisher[:72],
        section=clean(payload.get("section"))[:70],
        date=stamp,
        blocks=blocks,
        url=source_url,
        figure=read_figure(payload.get("figure")),
        author=author,
    )
