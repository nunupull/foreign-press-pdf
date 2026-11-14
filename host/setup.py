import argparse
import base64
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

from pipeline import GenerationError, check_dependencies


HOST = "com.foreign_press.reading_pdf"
ROOT = Path(__file__).resolve().parent
EXTENSION = ROOT.parent / "extension"
REGISTRY = r"Software\Google\Chrome\NativeMessagingHosts" + "\\" + HOST


def extension_id():
    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    key = base64.b64decode(manifest["key"], validate=True)
    return sha256(key).hexdigest()[:32].translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))


def check_launcher():
    launcher = ROOT / "reading-pdf-host.exe"
    if not launcher.is_file():
        raise GenerationError("缺少本机助手。请下载 GitHub Releases 的 Windows 安装包并完整解压。")
    return launcher


def register():
    import winreg

    launcher = check_launcher()
    (ROOT / "python-path.txt").write_text(sys.executable, encoding="utf-8")
    manifest = {
        "name": HOST,
        "description": "外刊精读 PDF 本机助手",
        "path": str(launcher),
        "type": "stdio",
        "allowed_origins": ["chrome-extension://" + extension_id() + "/"],
    }
    host_manifest = ROOT / "native-host.json"
    host_manifest.write_text(json.dumps(manifest, ensure_ascii=True, indent=2), encoding="utf-8")
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, REGISTRY) as key:
        winreg.SetValueEx(key, "", 0, winreg.REG_SZ, str(host_manifest))


def uninstall():
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, REGISTRY) as key:
            value, _ = winreg.QueryValueEx(key, "")
    except FileNotFoundError:
        return
    if Path(value).resolve() != ROOT / "native-host.json":
        raise GenerationError("Chrome 连接指向其他目录。请从对应安装目录运行卸载。")
    winreg.DeleteKey(winreg.HKEY_CURRENT_USER, REGISTRY)


def main():
    parser = argparse.ArgumentParser(description="配置 Chrome 外刊精读 PDF 的本机助手")
    options = parser.add_mutually_exclusive_group()
    options.add_argument("--check", action="store_true")
    options.add_argument("--uninstall", action="store_true")
    args = parser.parse_args()
    try:
        if sys.platform != "win32":
            raise GenerationError("这份安装包适用于 Windows。")
        if args.uninstall:
            uninstall()
            print("已移除当前目录的本机助手连接。")
            return 0
        check_dependencies()
        check_launcher()
        if args.check:
            print("Codex 已用 ChatGPT 登录，LaTeX 编译器可用。")
            return 0
        register()
        print("本机助手配置完成。")
        print("在 Chrome 中打开 chrome://extensions，开启开发者模式，点击「加载已解压的扩展程序」。")
        print(f"选择这个文件夹\n{EXTENSION}")
        return 0
    except subprocess.TimeoutExpired:
        print("配置超时。请先检查 Codex 能否打开，再重试。", file=sys.stderr)
        return 1
    except (GenerationError, OSError) as error:
        print(f"配置失败。{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
