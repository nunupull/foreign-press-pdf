"""Chrome / Edge Native Messaging host entrypoint."""

import base64
import json
import os
import struct
import sys
from threading import Event, Thread

from article import read_article
from pipeline import GenerationError, check_dependencies, generate_pdf, log_path, write_log
from providers import CancelledError
from settings import read_settings, redact


MAX_REQUEST_BYTES = 8 * 1024 * 1024
CHUNK = 480 * 1024
EXTRA_META = {
    "anki": ("tsv", "text/tab-separated-values;charset=utf-8"),
    "markdown": ("md", "text/markdown;charset=utf-8"),
    "tex": ("tex", "application/x-tex;charset=utf-8"),
}


def read_message():
    stream = sys.stdin.buffer
    size = stream.read(4)
    if not size:
        return None
    if len(size) != 4:
        raise ValueError("浏览器请求不完整。")
    length = struct.unpack("<I", size)[0]
    if not 0 < length <= MAX_REQUEST_BYTES:
        raise ValueError("浏览器请求体积超过限制。")
    raw = stream.read(length)
    if len(raw) != length:
        raise ValueError("浏览器请求不完整。")
    message = json.loads(raw)
    if not isinstance(message, dict):
        raise ValueError("浏览器请求格式无效。")
    return message


def send(message):
    data = json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def update(stage, **details):
    send({"type": "stage", "stage": stage, **details})


def watch_disconnect(cancel_event):
    """Signal cancellation when the browser closes stdin (disconnect/cancel/shutdown).

    Reads the raw OS file descriptor via os.read() rather than sys.stdin.buffer.read()
    so the daemon thread never holds CPython's BufferedReader lock across interpreter shutdown.
    """
    try:
        fd = sys.stdin.fileno()
        while True:
            chunk = os.read(fd, 1)
            if not chunk:
                cancel_event.set()
                return
    except OSError:
        cancel_event.set()


def main():
    if os.name == "nt":
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    check = False
    settings = None
    cancel_event = Event()
    try:
        message = read_message()
        if message is None:
            return
        watcher = Thread(target=watch_disconnect, args=(cancel_event,), daemon=True)
        watcher.start()
        action = message.get("action")
        if action == "check":
            check = True
            settings = read_settings(message.get("settings"), strict=True)
            _, _, status_text = check_dependencies(settings, cancel_event=cancel_event)
            send({"ok": True, "message": f"本机助手已连接。{status_text}。", "logPath": redact(str(log_path()), settings)})
            return
        if action != "generate":
            raise ValueError("浏览器请求的操作无效。")
        settings = read_settings(message.get("settings"), strict=True)
        article = read_article(message.get("article"))
        result = generate_pdf(article, update, settings=settings, cancel_event=cancel_event)
        for index, start in enumerate(range(0, len(result.pdf), CHUNK)):
            encoded = base64.b64encode(result.pdf[start:start + CHUNK]).decode("ascii")
            send({"type": "chunk", "index": index, "data": encoded})
        extra_keys = []
        for kind, raw in result.extras.items():
            ext, mime = EXTRA_META[kind]
            extra_parts = (len(raw) + CHUNK - 1) // CHUNK if raw else 0
            for index, start in enumerate(range(0, len(raw), CHUNK)):
                encoded = base64.b64encode(raw[start:start + CHUNK]).decode("ascii")
                send({"type": "extra", "kind": kind, "ext": ext, "mime": mime, "index": index, "parts": extra_parts, "data": encoded})
            if extra_parts:
                extra_keys.append(kind)
        send({
            "type": "complete",
            "parts": (len(result.pdf) + CHUNK - 1) // CHUNK,
            "warnings": result.warnings,
            "warningMessages": result.warning_messages,
            "extras": extra_keys,
        })
    except (BrokenPipeError, CancelledError):
        return
    except (GenerationError, ValueError) as error:
        text = "收到无效的数据。请重试。" if isinstance(error, (json.JSONDecodeError, UnicodeError)) else redact(str(error), settings)
        write_log(f"error ({'check' if check else 'generate'}): {text}", settings=settings)
        try:
            send({"ok": False, "type": "error", "message": text, "logPath": redact(str(log_path()), settings)})
        except BrokenPipeError:
            pass
    except Exception as error:
        name = type(error).__name__
        write_log(f"unexpected {name}: {error}", settings=settings)
        print(name, file=sys.stderr)
        text = "本机连接检查失败。请检查设置或重新运行 setup-win.cmd。" if check else "本机处理发生意外错误。请重试或查看本机日志。"
        try:
            send({"ok": False, "type": "error", "message": text, "logPath": redact(str(log_path()), settings)})
        except BrokenPipeError:
            pass


if __name__ == "__main__":
    main()
