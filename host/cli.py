"""Command-line interface for generating Foreign Press PDF handouts offline or via API/Codex."""

import argparse
from datetime import date
import json
import os
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from article import Analysis, Article, Figure, Notes, Paragraph, Vocabulary, read_article
from layout import LayoutPlan, OutlinePoint, StudyGuide
from pipeline import GenerationError, build_pdf, find_tex, generate_pdf, make_latex, select_analyses
from settings import ACCENTS, ANSWER_PLACEMENTS, DENSITIES, LEVELS, PAPERS, PRESETS, read_settings, with_env_overrides


def parse_text_file(path, *, title="", publisher="", author="", section="", stamp=""):
    raw = path.read_text(encoding="utf-8-sig").replace("\r\n", "\n").replace("\r", "\n")
    meta = {}
    if raw.startswith("---\n"):
        end = raw.find("\n---\n", 4)
        if end != -1:
            for line in raw[4:end].splitlines():
                if ":" in line:
                    k, v = line.split(":", 1)
                    meta[k.strip().lower()] = v.strip().strip("'\"")
            raw = raw[end + 5:]
    title = title or meta.get("title", "")
    blocks = []
    for chunk in re.split(r"\n\s*\n", raw.strip()):
        chunk = chunk.strip()
        if not chunk:
            continue
        if chunk.startswith("# ") and not title:
            title = chunk[2:].strip()
            continue
        if re.match(r"^#{2,6}\s+", chunk):
            blocks.append({"type": "heading", "text": re.sub(r"^#{2,6}\s+", "", chunk).strip()})
            continue
        lines = [line.strip() for line in chunk.splitlines() if line.strip()]
        if all(line.startswith(">") for line in lines):
            blocks.append({"type": "quote", "text": " ".join(line.lstrip("> ").strip() for line in lines)})
        elif all(re.match(r"^(?:[-*•]|\d+[.)])\s+", line) for line in lines):
            for line in lines:
                m = re.match(r"^([-*•]|\d+[.)])\s+(.*)$", line)
                bullet = "•" if m[1] in {"-", "*", "•"} else m[1].replace(")", ".")
                blocks.append({"type": "list_item", "bullet": bullet, "text": m[2].strip()})
        else:
            blocks.append({"type": "paragraph", "text": " ".join(lines)})
    return {
        "manual": True,
        "title": title or path.stem.replace("_", " "),
        "deck": meta.get("deck", ""),
        "publisher": publisher or meta.get("publisher") or meta.get("source") or "本地文章",
        "author": author or meta.get("author", ""),
        "section": section or meta.get("section", ""),
        "date": stamp or meta.get("date") or date.today().isoformat(),
        "url": meta.get("url", ""),
        "blocks": blocks,
    }


def load_bundle(bundle_path):
    """Load a pre-enriched deterministic JSON bundle (used for sample generation and offline tests)."""
    base = bundle_path.parent
    data = json.loads(bundle_path.read_text(encoding="utf-8"))
    art_raw = data["article"]

    def _load_fig(spec):
        if not spec:
            return None
        img_path = (base / spec["file"]).resolve()
        ext = img_path.suffix.lower().lstrip(".")
        if ext == "jpeg":
            ext = "jpg"
        return Figure(img_path.read_bytes(), spec.get("caption", ""), ext)

    blocks = []
    para_id = 0
    for item in art_raw["blocks"]:
        if isinstance(item, str):
            blocks.append(item)
        elif item.get("type") == "figure":
            blocks.append(_load_fig(item))
        elif item.get("type") == "heading":
            blocks.append(item["text"])
        else:
            para_id += 1
            kind = item.get("type", "paragraph")
            separate = item.get("separate", kind in {"quote", "list_item"})
            blocks.append(Paragraph(para_id, item["text"], separate, kind, item.get("bullet", "")))

    article = Article(
        title=art_raw["title"],
        deck=art_raw.get("deck", ""),
        publisher=art_raw.get("publisher", ""),
        section=art_raw.get("section", ""),
        date=art_raw.get("date", ""),
        blocks=blocks,
        url=art_raw.get("url", ""),
        figure=_load_fig(art_raw.get("figure")),
        author=art_raw.get("author", ""),
    )

    notes = {}
    for key, val in data["notes"].items():
        vocab = [
            Vocabulary(
                surface=v["surface"],
                term=v.get("term", v["surface"]),
                ipa=v.get("ipa", ""),
                pos=v.get("pos", ""),
                definition=v["definition"],
                synonym=v.get("synonym", ""),
                example=v.get("example", ""),
                example_zh=v.get("example_zh", ""),
                note=v.get("note", ""),
                definition_en=v.get("definition_en", ""),
                importance=v.get("importance", 3),
                usage=v.get("usage", ""),
            )
            for v in val.get("vocabulary", [])
        ]
        notes[int(key)] = Notes(val.get("translation", ""), vocab)

    analyses = [
        Analysis(
            id=a["id"],
            segments=[(s["kind"], s["text"]) for s in a["segments"]],
            context=a["context"],
            core=a["core"],
            details=a.get("details", []),
            meaning=a["meaning"],
            importance=a.get("importance", 4),
        )
        for a in data.get("analyses", [])
    ]
    header = (data.get("title_zh", ""), data.get("deck_zh", ""))
    plan_raw = data.get("plan", {})
    plan = LayoutPlan(
        join_after=frozenset(plan_raw.get("join_after", [])),
        columns=plan_raw.get("columns", "balanced"),
        spacing=plan_raw.get("spacing", "standard"),
        opening=plan_raw.get("opening", "plain"),
    )
    guide_raw = data.get("guide")
    guide = None
    if guide_raw:
        branches = [
            (b["label"], [OutlinePoint(p["end_paragraph"], p["label"], p["summary"]) for p in b["points"]])
            for b in guide_raw["branches"]
        ]
        exercises = [(e["prompt_zh"], e["cue"], e["answer_en"]) for e in guide_raw.get("exercises", [])]
        guide = StudyGuide(guide_raw["title"], branches, exercises)
    return article, notes, analyses, header, plan, guide


def main(argv=None):
    parser = argparse.ArgumentParser(description="从本地文章或 JSON 样稿包生成外刊精读 PDF")
    parser.add_argument("input", type=Path, help="输入的 .txt、.md、文章 .json，或配合 --from-bundle 使用的预生成包")
    parser.add_argument("-o", "--output", type=Path, required=True, help="输出 PDF 路径")
    parser.add_argument("--from-bundle", action="store_true", help="跳过模型调用，直接从预生成 JSON 包编译 PDF")
    parser.add_argument("--title", default="")
    parser.add_argument("--publisher", default="")
    parser.add_argument("--author", default="")
    parser.add_argument("--section", default="")
    parser.add_argument("--date", default="")
    parser.add_argument("--preset", choices=sorted(PRESETS), default="codex")
    parser.add_argument("--base-url", default="")
    parser.add_argument("--api-key", default="")
    parser.add_argument("--model", default="")
    parser.add_argument("--level", choices=sorted(LEVELS), default="ielts")
    parser.add_argument("--accent", choices=sorted(ACCENTS), default="us")
    parser.add_argument("--density", choices=sorted(DENSITIES), default="annotate")
    parser.add_argument("--paper", choices=sorted(PAPERS), default="a4")
    parser.add_argument("--no-translation", action="store_true")
    parser.add_argument("--no-en-definition", action="store_true")
    parser.add_argument("--answers", choices=sorted(ANSWER_PLACEMENTS), default="end")
    parser.add_argument("--anki", action="store_true", help="同时导出同名 .tsv Anki 生词表")
    parser.add_argument("--markdown", action="store_true", help="同时导出同名 .md 双语精读稿")
    parser.add_argument("--tex", action="store_true", help="同时导出同名 .tex 正文源码")
    args = parser.parse_args(argv)

    def progress(stage, **details):
        if stage == "enrich":
            print(f"[enrich] {details.get('completed', 0)}/{details.get('total', 1)}", flush=True)
        else:
            print(f"[{stage}]", flush=True)

    try:
        settings = read_settings({
            "preset": args.preset,
            "base_url": args.base_url,
            "api_key": args.api_key,
            "model": args.model,
            "level": args.level,
            "accent": args.accent,
            "density": args.density,
            "paper": args.paper,
            "show_translation": not args.no_translation,
            "show_en_definition": not args.no_en_definition,
            "answer_placement": args.answers,
            "export_anki": args.anki,
            "export_markdown": args.markdown,
            "export_tex": args.tex,
        })
        settings = with_env_overrides(settings, os.environ)
        if args.from_bundle:
            article, notes, candidates, header, plan, guide = load_bundle(args.input.resolve())
            engine = find_tex()
            with TemporaryDirectory(prefix="reading-cli-") as folder:
                work = Path(folder)
                _, _, _, display_numbers = make_latex(work, article, notes, [], header, plan, draft=True, settings=settings)
                analyses = select_analyses(candidates, display_numbers, max(1, len(candidates)))
                result = build_pdf(article, notes, analyses, header, engine, work, progress, plan, guide=guide, settings=settings)
        else:
            if args.input.suffix.lower() == ".json":
                payload = json.loads(args.input.read_text(encoding="utf-8-sig"))
            else:
                payload = parse_text_file(
                    args.input, title=args.title, publisher=args.publisher,
                    author=args.author, section=args.section, stamp=args.date,
                )
            article = read_article(payload)
            result = generate_pdf(article, progress, settings=settings)

        out = args.output.resolve()
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(result.pdf)
        print(f"已生成 {out} ({len(result.pdf):,} bytes)")
        ext_map = {"anki": ".tsv", "markdown": ".md", "tex": ".tex"}
        for kind, raw in result.extras.items():
            sidecar = out.with_suffix(ext_map[kind])
            sidecar.write_bytes(raw)
            print(f"已导出 {sidecar} ({len(raw):,} bytes)")
        if result.warning_messages:
            print("排版提示：")
            for msg in result.warning_messages:
                print(f"  - {msg}")
        return 0
    except (GenerationError, ValueError, OSError) as error:
        print(f"失败：{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
