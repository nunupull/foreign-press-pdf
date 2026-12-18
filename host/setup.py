"""Register or unregister the Foreign Press PDF native messaging host for Chrome and Edge."""

import argparse
import base64
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys

from pipeline import GenerationError, check_dependencies, find_tex, tex_engine_label


HOST = "com.foreign_press.reading_pdf"
ROOT = Path(__file__).resolve().parent
EXTENSION = ROOT.parent / "extension"
BROWSERS = (
    ("Chrome", r"Software\Google\Chrome\NativeMessagingHosts" + "\\" + HOST),
    ("Edge", r"Software\Microsoft\Edge\NativeMessagingHosts" + "\\" + HOST),
)
DEFAULT_CSC = Path(os.getenv("SystemRoot", r"C:\Windows")) / r"Microsoft.NET\Framework64\v4.0.30319\csc.exe"


def extension_id():
    manifest = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))
    key = base64.b64decode(manifest["key"], validate=True)
    return sha256(key).hexdigest()[:32].translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))


def ensure_launcher(*, build_if_missing=True):
    launcher = ROOT / "reading-pdf-host.exe"
    if launcher.is_file():
        return launcher
    source = ROOT / "Launcher.cs"
    if build_if_missing and source.is_file() and DEFAULT_CSC.is_file():
        print("正在使用 Windows .NET 编译器构建本机启动器…")
        subprocess.run([
            str(DEFAULT_CSC), "/nologo", "/target:exe", "/platform:anycpu",
            "/optimize+", "/out:" + str(launcher), str(source),
        ], check=True)
        if launcher.is_file():
            return launcher
    raise GenerationError("缺少本机启动器 reading-pdf-host.exe。请下载 GitHub Releases 的 Windows 安装包并完整解压，或运行 python tools/package_windows.py。")


def register():
    import winreg

    launcher = ensure_launcher(build_if_missing=True)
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
    registered = []
    for name, reg_path in BROWSERS:
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, reg_path) as key:
            winreg.SetValueEx(key, "", 0, winreg.REG_SZ, str(host_manifest))
        registered.append(name)
    return registered


def uninstall():
    import winreg

    removed = []
    skipped = []
    target = (ROOT / "native-host.json").resolve()
    for name, reg_path in BROWSERS:
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, reg_path) as key:
                value, _ = winreg.QueryValueEx(key, "")
        except FileNotFoundError:
            continue
        if Path(value).resolve() != target:
            skipped.append(name)
            continue
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, reg_path)
        removed.append(name)
    return removed, skipped


def main():
    parser = argparse.ArgumentParser(description="配置 Chrome / Edge 外刊精读 PDF 的本机助手")
    options = parser.add_mutually_exclusive_group()
    options.add_argument("--check", action="store_true")
    options.add_argument("--uninstall", action="store_true")
    args = parser.parse_args()
    try:
        if sys.platform != "win32":
            raise GenerationError("此安装脚本适用于 Windows。")
        if args.uninstall:
            removed, skipped = uninstall()
            if removed:
                print(f"已移除以下浏览器的本机助手连接：{', '.join(removed)}。")
            else:
                print("当前目录没有已注册的本机助手连接。")
            if skipped:
                print(f"注意：{', '.join(skipped)} 当前指向其他安装目录，未改动。")
            return 0

        engine = find_tex()
        print(f"LaTeX 编译器可用：{tex_engine_label(engine)}")
        try:
            _, _, codex_status = check_dependencies()
            print(f"默认模型后端就绪：{codex_status}")
        except GenerationError:
            print("提示：未检测到已登录的 Codex CLI（不影响安装）。加载扩展后可在「设置」中填入 DeepSeek / OpenAI / Gemini / Claude 的 API Key，或连接本机 Ollama。")

        if args.check:
            ensure_launcher(build_if_missing=False)
            print("本机助手启动器已就绪。")
            return 0

        registered = register()
        print(f"本机助手配置完成（已注册：{' / '.join(registered)}）。")
        print("接下来在 Chrome 打开 chrome://extensions（或在 Edge 打开 edge://extensions），")
        print("开启「开发者模式」，点击「加载已解压的扩展程序」，选择这个文件夹：")
        print(f"{EXTENSION}")
        return 0
    except subprocess.TimeoutExpired:
        print("配置超时。请先检查本机环境后重试。", file=sys.stderr)
        return 1
    except (GenerationError, OSError, subprocess.CalledProcessError) as error:
        print(f"配置失败。{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
