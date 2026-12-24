"""Build the downloadable Windows x64 release from this source tree."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
EXTENSION = ROOT / "extension"
RUNTIMES = (
    (
        "python-3.14.10-embed-amd64.zip",
        "https://www.python.org/ftp/python/3.14.10/python-3.14.10-embed-amd64.zip",
        "90905e64a840557d8c1bc4f5b74db3d7ee85e3ffb217611cac1c7813acea4159",
    ),
    (
        "tectonic-0.17.0-x86_64-pc-windows-msvc.zip",
        "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.17.0/"
        "tectonic-0.17.0-x86_64-pc-windows-msvc.zip",
        "f61ce51f0b0ade1015b7de7ef368541c5424e9756ecbd0d7af97d6d48030845f",
    ),
    (
        "LICENSE-Tectonic.txt",
        "https://raw.githubusercontent.com/tectonic-typesetting/tectonic/"
        "tectonic%400.17.0/LICENSE",
        "814a258f76e420b25cb3c07172eb2b3956f34cefbf0a650413b78e65c425f306",
    ),
)


def artifact(cache, name, url, expected_sha256):
    path = cache / name
    if not path.is_file():
        print(f"Downloading {name}", flush=True)
        with urlopen(url, timeout=60) as response:
            data = response.read()
        if sha256(data).hexdigest() != expected_sha256:
            raise SystemExit(f"SHA-256 mismatch after downloading {name}")
        path.write_bytes(data)
    if sha256(path.read_bytes()).hexdigest() != expected_sha256:
        raise SystemExit(f"SHA-256 mismatch in cache: {path}")
    return path


def release_files():
    yield from (ROOT / name for name in ("LICENSE", "README.md", "THIRD_PARTY.md", "setup-win.cmd"))
    yield from sorted((ROOT / "docs" / "images").glob("*.png"))
    yield ROOT / "examples" / "sample.pdf"
    yield Path(__file__).resolve()
    for suffix in ("*.js", "*.html", "*.css", "manifest.json"):
        yield from sorted(EXTENSION.glob(suffix))
    for icon_glob in ("*.png", "*.svg"):
        yield from sorted((EXTENSION / "icons").glob(icon_glob))
    yield from sorted((EXTENSION / "fonts").glob("*.woff2"))
    yield from sorted((ROOT / "host").glob("*.py"))
    yield from (ROOT / "host" / name for name in ("Launcher.cs", "editorial.txt", "edition.sty"))
    yield from (ROOT / "host" / "latex" / name for name in ("main.tex", "reading.sty", "import_article.py"))


def build(destination, cache, compiler):
    destination.mkdir(parents=True, exist_ok=True)
    cache.mkdir(parents=True, exist_ok=True)
    python_zip, tectonic_zip, tectonic_license = (artifact(cache, *entry) for entry in RUNTIMES)
    version = json.loads((EXTENSION / "manifest.json").read_text(encoding="utf-8"))["version"]
    name = f"foreign-press-pdf-{version}-chrome-win64.zip"
    with tempfile.TemporaryDirectory(dir=destination) as directory:
        stage = Path(directory)
        launcher = stage / "reading-pdf-host.exe"
        subprocess.run([
            str(compiler), "/nologo", "/target:exe", "/platform:anycpu",
            "/optimize+", "/out:" + str(launcher), str(ROOT / "host" / "Launcher.cs"),
        ], check=True)
        package = stage / name
        prefix = "foreign-press-pdf/"
        with ZipFile(package, "w", ZIP_DEFLATED, compresslevel=6) as release:
            for file in release_files():
                release.write(file, prefix + file.relative_to(ROOT).as_posix())
            release.write(launcher, prefix + "host/reading-pdf-host.exe")
            release.write(tectonic_license, prefix + "host/LICENSE-Tectonic.txt")
            with ZipFile(tectonic_zip) as upstream:
                engine = next(file for file in upstream.namelist() if Path(file).name == "tectonic.exe")
                release.writestr(prefix + "host/tectonic.exe", upstream.read(engine))
            with ZipFile(python_zip) as upstream:
                for entry in upstream.infolist():
                    if not entry.is_dir():
                        data = upstream.read(entry)
                        if entry.filename.endswith("._pth"):
                            # Expose the shipped host modules to the isolated interpreter.
                            data = data.rstrip() + b"\r\n..\r\n"
                        release.writestr(prefix + "host/python/" + entry.filename, data)
        with ZipFile(package) as release:
            required = (
                "LICENSE",
                "host/python/python.exe",
                "host/tectonic.exe",
                "host/reading-pdf-host.exe",
                "host/python/LICENSE.txt",
                "host/LICENSE-Tectonic.txt",
                "host/compiler.py",
                "host/diagnostics.py",
                "host/enrichment.py",
                "host/providers.py",
                "host/settings.py",
                "extension/crash-net.js",
                "extension/options.html",
                "extension/paste.js",
                "extension/queue-store.js",
            )
            if release.testzip() or not all(prefix + file in release.namelist() for file in required):
                raise SystemExit("Release archive verification failed")
        output = destination / name
        shutil.move(package, output)
    checksum = sha256(output.read_bytes()).hexdigest()
    output.with_suffix(output.suffix + ".sha256").write_text(f"{checksum}  {name}\n", encoding="ascii")
    print(f"{output} ({output.stat().st_size:,} bytes)")
    print(f"SHA-256 {checksum}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    parser.add_argument("--cache", type=Path, default=ROOT / "dist" / "cache")
    parser.add_argument("--csc", type=Path, default=Path(r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"))
    args = parser.parse_args()
    if not args.csc.is_file():
        parser.error("Pass the path to the Windows C# compiler with --csc.")
    build(args.output.resolve(), args.cache.resolve(), args.csc.resolve())


if __name__ == "__main__":
    main()
