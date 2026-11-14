import base64
import json
import os
import struct
import sys

from article import read_article
from pipeline import GenerationError, check_dependencies, generate_pdf


CHUNK = 480 * 1024


def read_message():
    stream = sys.stdin.buffer
    size = stream.read(4)
    if not size:
        return None
    if len(size) != 4:
        raise ValueError("Chrome 请求不完整。")
    length = struct.unpack("<I", size)[0]
    if not 0 < length <= 1024 * 1024:
        raise ValueError("Chrome 请求大小无效。")
    raw = stream.read(length)
    if len(raw) != length:
        raise ValueError("Chrome 请求不完整。")
    message = json.loads(raw)
    if not isinstance(message, dict):
        raise ValueError("Chrome 请求格式无效。")
    return message


def send(message):
    data = json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(data)))
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()


def update(stage, **details):
    send({"type": "stage", "stage": stage, **details})


def main():
    if os.name == "nt":
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    check = False
    try:
        message = read_message()
        if message is None:
            return
        if message.get("action") == "check":
            check = True
            check_dependencies()
            send({"ok": True, "message": "本机助手已连接。Codex 已登录，LaTeX 编译器可用。"})
            return
        if message.get("action") != "generate":
            raise ValueError("Chrome 请求的操作无效。")
        article = read_article(message.get("article"))
        pdf, warnings = generate_pdf(article, update)
        for index, start in enumerate(range(0, len(pdf), CHUNK)):
            encoded = base64.b64encode(pdf[start:start + CHUNK]).decode("ascii")
            send({"type": "chunk", "index": index, "data": encoded})
        send({"type": "complete", "parts": (len(pdf) + CHUNK - 1) // CHUNK, "warnings": warnings})
    except BrokenPipeError:
        return
    except (GenerationError, ValueError) as error:
        message = str(error) if not isinstance(error, (json.JSONDecodeError, UnicodeError)) else "收到无效的数据。请重试。"
        send({"ok": False, "type": "error", "message": message})
    except Exception as error:
        print(type(error).__name__, file=sys.stderr)
        message = "本机连接检查失败。请运行 setup-win.cmd 检查环境。" if check else "本机处理失败。请重试或检查连接。"
        send({"ok": False, "type": "error", "message": message})


if __name__ == "__main__":
    main()
