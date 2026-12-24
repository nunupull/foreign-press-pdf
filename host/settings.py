"""Validated user settings and model provider presets."""

from dataclasses import dataclass, replace
import re
from urllib.parse import urlsplit


PRESETS = {
    "codex": ("codex", "", "", False, "Codex CLI"),
    "deepseek": ("openai", "https://api.deepseek.com/v1", "deepseek-chat", True, "DeepSeek"),
    "openai": ("openai", "https://api.openai.com/v1", "gpt-4.1-mini", True, "OpenAI"),
    "gemini": ("gemini", "https://generativelanguage.googleapis.com/v1beta", "gemini-2.5-flash", True, "Google Gemini"),
    "anthropic": ("anthropic", "https://api.anthropic.com/v1", "claude-sonnet-4-5", True, "Anthropic Claude"),
    "openrouter": ("openai", "https://openrouter.ai/api/v1", "openai/gpt-4.1-mini", True, "OpenRouter"),
    "siliconflow": ("openai", "https://api.siliconflow.cn/v1", "deepseek-ai/DeepSeek-V3", True, "SiliconFlow"),
    "ollama": ("openai", "http://127.0.0.1:11434/v1", "qwen3:8b", False, "Ollama"),
    "custom": ("openai", "", "", False, "自定义接口"),
}

BACKENDS = frozenset({"codex", "openai", "gemini", "anthropic"})
LEVELS = frozenset({"cet4", "cet6", "ielts", "gre"})
ACCENTS = frozenset({"us", "uk"})
DENSITIES = frozenset({"annotate", "standard", "compact"})
PAPERS = frozenset({"a4", "b5", "tablet"})
ANSWER_PLACEMENTS = frozenset({"end", "inline", "hidden"})
REASONING_EFFORTS = frozenset({"", "low", "medium", "high"})

LEVEL_GUIDANCE = {
    "cet4": (
        "面向四六级起步读者。挑出高中/四级高频核心词以外的生词、重要熟词僻义、固定搭配与实用句式；"
        "普通段落约每 12 至 16 个英文词选 1 条，单段最多 12 条；略过 a/the/is/although/because/since/once/follow 等最基础功能词和常见简单词（除非出现罕见引申义）。"
    ),
    "cet6": (
        "面向六级/考研读者。挑出四级以上进阶词汇、熟词僻义、外刊常见搭配、词义辨析与可迁移写作句式；"
        "普通段落约每 16 至 22 个英文词选 1 条，单段最多 10 条；略过四级常见词的常规义项。"
    ),
    "ielts": (
        "面向雅思/托福及中高阶外刊读者（CEFR B2–C2）。挑出进阶词汇、精准动词/形容词、地道新闻搭配、习语和可迁移到写作的句式；"
        "普通段落约每 20 至 28 个英文词选 1 条，单段最多 8 条；略过常见基础词、简单连词和直白短语（如 as a result、consider、midday、more than half of）。"
    ),
    "gre": (
        "面向高阶/GRE 读者（CEFR C2）。仅挑出高阶书面词、微妙语域辨析、专业术语、修辞表达和精炼的高分句式；"
        "普通段落约每 30 至 45 个英文词选 1 条，单段最多 6 条；宁缺毋滥。"
    ),
}

LEVEL_MAX_PER_PARAGRAPH = {"cet4": 12, "cet6": 10, "ielts": 8, "gre": 6}


@dataclass(frozen=True)
class Settings:
    preset: str = "codex"
    backend: str = "codex"
    base_url: str = ""
    api_key: str = ""
    model: str = ""
    reasoning_effort: str = ""
    level: str = "ielts"
    accent: str = "us"
    density: str = "annotate"
    paper: str = "a4"
    show_translation: bool = True
    show_en_definition: bool = True
    answer_placement: str = "end"
    export_anki: bool = False
    export_markdown: bool = False
    export_tex: bool = False
    concurrency: int = 2

    def cache_signature(self):
        """Return a stable dict of fields that affect model output (never includes secrets)."""
        return {
            "backend": self.backend,
            "model": self.model,
            "reasoning_effort": self.reasoning_effort,
            "level": self.level,
            "accent": self.accent,
            "show_translation": self.show_translation,
            "show_en_definition": self.show_en_definition,
            "answer_placement": self.answer_placement,
        }

    def label(self):
        preset_name = PRESETS.get(self.preset, PRESETS["custom"])[4]
        if self.backend == "codex":
            return f"Codex ({self.model})" if self.model else "Codex"
        return f"{preset_name} ({self.model})" if self.model else preset_name


def _text(value, limit=256):
    if not isinstance(value, str):
        return ""
    return value.strip()[:limit]


def _choice(value, allowed, default):
    return value if isinstance(value, str) and value in allowed else default


def _flag(value, default):
    return value if isinstance(value, bool) else default


def validate_base_url(raw):
    value = _text(raw, 512).rstrip("/")
    if not value:
        return ""
    if re.search(r"[\x00-\x20\x7f\\]", value):
        raise ValueError("接口地址（Base URL）包含无效字符。")
    try:
        parsed = urlsplit(value)
        parsed.port
    except ValueError:
        raise ValueError("接口地址（Base URL）格式无效。") from None
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("接口地址（Base URL）必须以 http:// 或 https:// 开头。")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("接口地址（Base URL）中不能包含用户名或密码。")
    return value


def read_settings(raw=None, *, strict=False):
    """Parse untrusted settings dict into a validated Settings instance."""
    if not isinstance(raw, dict):
        return Settings()
    preset = _choice(raw.get("preset"), PRESETS, "codex")
    default_backend, default_url, default_model, _, _ = PRESETS[preset]
    backend = _choice(raw.get("backend"), BACKENDS, default_backend)
    if preset != "custom" and "backend" not in raw:
        backend = default_backend

    raw_url = _text(raw.get("base_url"), 512)
    base_url = validate_base_url(raw_url or default_url) if backend != "codex" else ""
    api_key = _text(raw.get("api_key"), 512)
    if re.search(r"[\r\n\x00]", api_key):
        raise ValueError("API Key 包含非法换行或控制字符。")
    model = _text(raw.get("model"), 160) or (default_model if backend != "codex" else "")
    if strict and backend != "codex":
        if not base_url:
            raise ValueError("请在设置中填写接口地址（Base URL）。")
        if not model:
            raise ValueError("请在设置中填写模型名称。")
        requires_key = PRESETS[preset][3] if preset in PRESETS else False
        if requires_key and not api_key:
            raise ValueError(f"请在设置中填写 {PRESETS[preset][4]} 的 API Key。")

    default_concurrency = 2 if backend == "codex" else 3
    raw_concurrency = raw.get("concurrency")
    concurrency = (
        raw_concurrency
        if type(raw_concurrency) is int and 1 <= raw_concurrency <= 4
        else default_concurrency
    )
    return Settings(
        preset=preset,
        backend=backend,
        base_url=base_url,
        api_key=api_key,
        model=model,
        reasoning_effort=_choice(raw.get("reasoning_effort"), REASONING_EFFORTS, ""),
        level=_choice(raw.get("level"), LEVELS, "ielts"),
        accent=_choice(raw.get("accent"), ACCENTS, "us"),
        density=_choice(raw.get("density"), DENSITIES, "annotate"),
        paper=_choice(raw.get("paper"), PAPERS, "a4"),
        show_translation=_flag(raw.get("show_translation"), True),
        show_en_definition=_flag(raw.get("show_en_definition"), True),
        answer_placement=_choice(raw.get("answer_placement"), ANSWER_PLACEMENTS, "end"),
        export_anki=_flag(raw.get("export_anki"), False),
        export_markdown=_flag(raw.get("export_markdown"), False),
        export_tex=_flag(raw.get("export_tex"), False),
        concurrency=concurrency,
    )


_MODERN_SECRET_PATTERNS = (
    re.compile(r"(?i)(bearer\s+|x-api-key[:=\s]+|x-goog-api-key[:=\s]+|[?&]key=)[A-Za-z0-9._~+/=-]{8,}"),
    re.compile(r"\b(?:sk-proj-|sk-svcacct-|sk-ant-|sk-)[A-Za-z0-9_-]{16,}\b"),
    re.compile(r"\bgsk_[A-Za-z0-9]{20,}\b"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{35}\b"),
    re.compile(r"\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bhf_[A-Za-z0-9]{20,}\b"),
)
_WIN_HOME_RE = re.compile(
    r"[A-Za-z]:[\\/]Users[\\/](?!Public\b|Default\b|All Users\b|runneradmin\b)[A-Za-z0-9._-]+",
    re.IGNORECASE,
)
_POSIX_HOME_RE = re.compile(
    r"/(?:Users|home)/(?!Shared\b|runner\b)[A-Za-z0-9._-]+",
)


def redact(text, settings=None):
    """Ensure API keys and personal OS user paths never leak into errors or logs."""
    if not text:
        return ""
    value = str(text)
    if settings and settings.api_key and len(settings.api_key) >= 6:
        value = value.replace(settings.api_key, "[REDACTED]")
    value = _MODERN_SECRET_PATTERNS[0].sub(r"\1[REDACTED]", value)
    for pattern in _MODERN_SECRET_PATTERNS[1:]:
        value = pattern.sub("[REDACTED]", value)
    value = _WIN_HOME_RE.sub("%USERPROFILE%", value)
    value = _POSIX_HOME_RE.sub("~", value)
    return value


def with_env_overrides(settings, env):
    """Apply optional CLI environment variables without mutating existing values."""
    updates = {}
    if settings.backend != "codex" and not settings.api_key:
        for name in ("READING_PDF_API_KEY", "OPENAI_API_KEY", "DEEPSEEK_API_KEY", "GEMINI_API_KEY", "ANTHROPIC_API_KEY"):
            if env.get(name, "").strip():
                updates["api_key"] = env[name].strip()
                break
    return replace(settings, **updates) if updates else settings
