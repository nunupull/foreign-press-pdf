from dataclasses import dataclass
import base64
from datetime import date
import re
from urllib.parse import quote, urlsplit


@dataclass
class Paragraph:
    id: int
    text: str
    separate: bool = False


@dataclass
class Figure:
    png: bytes
    caption: str


@dataclass
class Article:
    title: str
    deck: str
    publisher: str
    section: str
    date: str
    blocks: list[str | Paragraph]
    url: str = ""
    figure: Figure | None = None

    @property
    def paragraphs(self):
        return [block for block in self.blocks if isinstance(block, Paragraph)]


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


def read_figure(value):
    if not isinstance(value, dict):
        return None
    data = value.get("png")
    if not isinstance(data, str) or len(data) > 430_000:
        return None
    try:
        png = base64.b64decode(data, validate=True)
    except ValueError:
        return None
    if len(png) < 33 or png[:16] != b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR":
        return None
    width = int.from_bytes(png[16:20], "big")
    height = int.from_bytes(png[20:24], "big")
    if not (1 <= width <= 650 and 1 <= height <= 650):
        return None
    if not png.endswith(b"\x00\x00\x00\x00IEND\xaeB\x60\x82"):
        return None
    return Figure(png, clean(value.get("caption"))[:220])


POS_ALIASES = {
    "noun": "n.", "n": "n.", "名词": "n.", "专有名词": "n.", "proper noun": "n.",
    "复数名词": "n.", "可数名词": "n.", "不可数名词": "n.",
    "verb": "v.", "v": "v.", "动词": "v.", "及物动词": "v.", "不及物动词": "v.",
    "adjective": "adj.", "adj": "adj.", "形容词": "adj.",
    "adverb": "adv.", "adv": "adv.", "副词": "adv.",
    "preposition": "prep.", "prep": "prep.", "介词": "prep.",
    "conjunction": "conj.", "conj": "conj.", "连词": "conj.",
    "determiner": "det.", "det": "det.", "限定词": "det.",
    "pronoun": "pron.", "pron": "pron.", "代词": "pron.",
    "interjection": "interj.", "interj": "interj.", "感叹词": "interj.",
    "phrasal verb": "phr. v.", "phr. v": "phr. v.", "短语动词": "phr. v.",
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
    r"copyright\s*©|appeared in the .{1,80} print edition\b)",
    re.IGNORECASE,
)
FT_BYLINE = re.compile(
    r"[\w.’'-]+(?: [\w.’'-]+){1,4} is (?:the )?(?:FT|Financial Times)(?:[’']\s*s)? "
    r"[\w ,&'-]{0,75}\b(?:bureau chief|correspondent|editor|reporter|columnist)[.!]?",
    re.IGNORECASE,
)


def read_article(payload):
    if not isinstance(payload, dict):
        raise ValueError("没有收到正文。请从 Chrome 重新生成。")
    raw_url = payload.get("url")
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
    publishers = {"ft.com": "Financial Times", "bloomberg.com": "Bloomberg", "wsj.com": "The Wall Street Journal"}
    publisher = next((name for domain, name in publishers.items()
                      if host == domain or host.endswith("." + domain)), None)
    publisher = publisher or clean(payload.get("publisher")) or host.removeprefix("www.")
    source_url = quote(url.geturl(), safe=":/?[]@$&=+,;._~!%*#-")
    title = clean(payload.get("title"))
    if not title or len(title) > 500:
        raise ValueError("文章标题缺失或过长。")
    deck = clean(payload.get("deck"))
    source_blocks = []
    size = 0
    raw = payload.get("blocks")
    if not isinstance(raw, list) or len(raw) > 350:
        raise ValueError("文章段落过多或格式无效。")
    for block in raw:
        if not isinstance(block, dict):
            raise ValueError("正文格式无效。")
        text = clean(block.get("text"))
        size += len(text)
        if not text:
            continue
        kind = block.get("type")
        if kind not in {"heading", "paragraph"}:
            raise ValueError("正文格式无效。")
        author_bio = publisher == "Financial Times" and FT_BYLINE.fullmatch(text)
        if text not in {title, deck} and not DATE_LABEL.fullmatch(text) and not PROMO.match(text) and not author_bio:
            separate = block.get("keepSeparate") is True or text.startswith(("“", '"', "‘"))
            source_blocks.append((kind, text, separate))
    blocks = []
    number = words = 0
    for kind, text, separate in source_blocks:
        if kind == "heading":
            blocks.append(text)
        else:
            number += 1
            words += word_count(text)
            blocks.append(Paragraph(number, text, separate))
    if size > 65000:
        raise ValueError("文章超过 65,000 字符，无法在一次任务中生成完整讲义。")
    if words < 60 or number == 0:
        raise ValueError("没有读到足够的英文正文。请确认文章已经展开。")
    stamp = clean(payload.get("date"))
    try:
        stamp = date.fromisoformat(stamp).isoformat() if re.fullmatch(r"\d{4}-\d\d-\d\d", stamp) else ""
    except ValueError:
        stamp = ""
    return Article(title, deck[:900], publisher[:72],
                   clean(payload.get("section"))[:70], stamp, blocks, source_url, read_figure(payload.get("figure")))
