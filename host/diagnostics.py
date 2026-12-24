"""Shared error types, generation result payload, and redacted host logging."""

from dataclasses import dataclass
from datetime import datetime
import os
from pathlib import Path
from tempfile import gettempdir

from settings import redact


MAX_LOG_BYTES = 512 * 1024


class GenerationError(Exception):
    """An error that can be safely displayed in the browser UI."""


class RetryableBatchError(GenerationError):
    """An incomplete request that can be attempted once more."""


@dataclass
class GenerationResult:
    pdf: bytes
    warnings: bool
    warning_messages: list[str]
    extras: dict[str, bytes]


def log_path():
    base = Path(os.getenv("LOCALAPPDATA") or gettempdir())
    folder = base / "foreign-press-pdf"
    try:
        folder.mkdir(parents=True, exist_ok=True)
        return folder / "host.log"
    except OSError:
        return Path(gettempdir()) / "foreign-press-pdf.log"


def write_log(message, *, settings=None):
    path = log_path()
    try:
        if path.is_file() and path.stat().st_size > MAX_LOG_BYTES:
            backup = path.with_suffix(".log.1")
            os.replace(path, backup)
        stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        line = f"[{stamp}] {redact(str(message), settings)}\n"
        with path.open("a", encoding="utf-8", errors="replace") as handle:
            handle.write(line)
    except OSError:
        pass
