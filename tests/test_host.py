"""Unit tests for the Python host modules (stdlib only, no external services)."""

import base64
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import struct
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
import unittest

HOST_DIR = Path(__file__).resolve().parents[1] / "host"
sys.path.insert(0, str(HOST_DIR))

from article import Analysis, Article, Figure, Notes, Paragraph, Vocabulary, english_pos, read_article, read_figure
from exporter import render_anki_tsv, render_markdown
from layout import LayoutPlan, OutlinePoint, StudyGuide, make_latex, sidebar_pages
from pipeline import (
    adjust_layout,
    align_segments,
    describe_warnings,
    normalize_definition_en,
    parse_enrichment,
    parse_study_guide,
    select_analyses,
    should_retry_tectonic_online,
)
from providers import (
    CancelledError,
    OpenAICompatibleProvider,
    ProviderError,
    extract_json_object,
    run_process,
    strip_additional_properties,
)
from schema import BRIEF_SCHEMA
from settings import Settings, read_settings, redact


def _make_tiny_png(width=4, height=3):
    import zlib
    sig = b"\x89PNG\r\n\x1a\n"
    ihdr_data = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    ihdr = struct.pack(">I", len(ihdr_data)) + b"IHDR" + ihdr_data + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr_data) & 0xFFFFFFFF)
    raw = b"".join(b"\x00" + b"\xff\x00\x00" * width for _ in range(height))
    idat_data = zlib.compress(raw)
    idat = struct.pack(">I", len(idat_data)) + b"IDAT" + idat_data + struct.pack(">I", zlib.crc32(b"IDAT" + idat_data) & 0xFFFFFFFF)
    iend = b"\x00\x00\x00\x00IEND\xaeB\x60\x82"
    return sig + ihdr + idat + iend


def _make_tiny_jpeg(width=1200, height=800):
    # Minimal valid SOI + SOF0 + EOI frame for dimension validation.
    sof_body = struct.pack(">BHHB", 8, height, width, 3) + b"\x01\x11\x00\x02\x11\x01\x03\x11\x01"
    sof = b"\xff\xc0" + struct.pack(">H", len(sof_body) + 2) + sof_body
    return b"\xff\xd8" + sof + b"\xff\xd9"


class ArticleTests(unittest.TestCase):
    def test_png_and_jpeg_figures(self):
        png_b64 = base64.b64encode(_make_tiny_png(320, 200)).decode("ascii")
        fig_legacy = read_figure({"png": png_b64, "caption": "Chart A"})
        self.assertIsNotNone(fig_legacy)
        self.assertEqual(fig_legacy.ext, "png")
        self.assertEqual(fig_legacy.caption, "Chart A")

        jpg_b64 = base64.b64encode(_make_tiny_jpeg(1400, 900)).decode("ascii")
        fig_jpg = read_figure({"data": jpg_b64, "mime": "image/jpeg", "caption": "Photo"})
        self.assertIsNotNone(fig_jpg)
        self.assertEqual(fig_jpg.ext, "jpg")

        # Reject mismatched MIME or oversized dimensions.
        self.assertIsNone(read_figure({"data": jpg_b64, "mime": "image/png"}))
        huge_b64 = base64.b64encode(_make_tiny_jpeg(2400, 1200)).decode("ascii")
        self.assertIsNone(read_figure({"data": huge_b64, "mime": "image/jpeg"}))

    def test_read_article_quotes_lists_inline_figures_and_author(self):
        jpg_b64 = base64.b64encode(_make_tiny_jpeg(800, 500)).decode("ascii")
        body = " ".join(["word"] * 35)
        payload = {
            "url": "https://www.economist.com/finance/2026/11/10/test?utm_source=x",
            "title": "A test story",
            "author": "By Jane Doe",
            "section": "Finance",
            "date": "2026-11-10",
            "blocks": [
                {"type": "paragraph", "text": body + "."},
                {"type": "quote", "text": "A striking quotation worth highlighting inside the article text."},
                {"type": "figure", "data": jpg_b64, "mime": "image/jpeg", "caption": "Figure 1"},
                {"type": "list_item", "bullet": "1.", "text": body + "."},
            ],
        }
        article = read_article(payload)
        self.assertEqual(article.publisher, "The Economist")
        self.assertEqual(article.author, "Jane Doe")
        self.assertEqual(len(article.paragraphs), 3)
        self.assertEqual(article.paragraphs[1].kind, "quote")
        self.assertTrue(article.paragraphs[1].separate)
        self.assertEqual(article.paragraphs[2].kind, "list_item")
        self.assertEqual(article.paragraphs[2].bullet, "1.")
        self.assertIsInstance(article.blocks[2], Figure)

    def test_manual_article_allows_empty_url(self):
        body = " ".join(["analysis"] * 65) + "."
        art = read_article({"manual": True, "title": "Pasted Note", "url": "", "blocks": [{"type": "paragraph", "text": body}]})
        self.assertEqual(art.url, "")
        self.assertEqual(art.publisher, "自选文章")
        with self.assertRaises(ValueError):
            read_article({"title": "No URL", "url": "", "blocks": [{"type": "paragraph", "text": body}]})

    def test_pos_aliases(self):
        self.assertEqual(english_pos("phrasal verb"), "phr. v.")
        self.assertEqual(english_pos("prep. phr."), "prep. phr.")
        self.assertEqual(english_pos("名词"), "n.")


class SettingsAndProviderTests(unittest.TestCase):
    def test_settings_presets_and_redaction(self):
        s = read_settings({"preset": "deepseek", "api_key": "sk-secret-123456", "level": "gre", "accent": "uk"}, strict=True)
        self.assertEqual(s.backend, "openai")
        self.assertEqual(s.base_url, "https://api.deepseek.com/v1")
        self.assertEqual(s.model, "deepseek-chat")
        self.assertNotIn("sk-secret-123456", json.dumps(s.cache_signature()))
        self.assertEqual(redact("failed with sk-secret-123456", s), "failed with [REDACTED]")
        self.assertEqual(redact("Bearer abcdefgh12345"), "Bearer [REDACTED]")

        with self.assertRaises(ValueError):
            read_settings({"preset": "deepseek", "api_key": ""}, strict=True)
        with self.assertRaises(ValueError):
            read_settings({"preset": "custom", "base_url": "file:///etc/passwd", "model": "x"})

    def test_ollama_allows_empty_key(self):
        s = read_settings({"preset": "ollama"}, strict=True)
        self.assertEqual(s.base_url, "http://127.0.0.1:11434/v1")
        self.assertEqual(s.api_key, "")

    def test_extract_json_and_strip_schema(self):
        self.assertEqual(extract_json_object('```json\n{"a": 1}\n```'), {"a": 1})
        self.assertEqual(extract_json_object('Here is it: {"ok": true} thanks'), {"ok": True})
        stripped = strip_additional_properties(BRIEF_SCHEMA)
        self.assertNotIn("additionalProperties", json.dumps(stripped))

    def test_openai_provider_fallback_to_json_object(self):
        seen_formats = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                return

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length))
                fmt = body.get("response_format", {}).get("type")
                seen_formats.append(fmt)
                if fmt == "json_schema":
                    self.send_response(400)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"error": {"message": "json_schema response_format is unsupported"}}).encode())
                    return
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                reply = {"choices": [{"message": {"content": json.dumps({"summary_zh": "ok", "tone": "news", "glossary": []})}}]}
                self.wfile.write(json.dumps(reply).encode())

        server = HTTPServer(("127.0.0.1", 0), Handler)
        port = server.server_address[1]
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            settings = Settings(preset="custom", backend="openai", base_url=f"http://127.0.0.1:{port}/v1", model="demo")
            provider = OpenAICompatibleProvider(settings)
            result = provider.complete_json("sys", "usr", BRIEF_SCHEMA, work=Path("."), name="t")
            self.assertEqual(result["summary_zh"], "ok")
            self.assertEqual(seen_formats, ["json_schema", "json_object"])
        finally:
            server.shutdown()
            server.server_close()

    def test_run_process_cancellation(self):
        cancel = Event()
        cancel.set()
        with self.assertRaises(CancelledError):
            run_process([sys.executable, "-c", "import time; time.sleep(5)"], Path("."), cancel_event=cancel)

    def test_native_host_framed_error_does_not_leak_key(self):
        import subprocess
        req = json.dumps({
            "action": "check",
            "settings": {
                "preset": "custom",
                "backend": "openai",
                "base_url": "file:///bad",
                "api_key": "sk-topsecret-999999",
                "model": "demo",
            },
        }).encode("utf-8")
        framed = struct.pack("<I", len(req)) + req
        proc = subprocess.run(
            [sys.executable, "-B", str(HOST_DIR / "native_host.py")],
            input=framed,
            capture_output=True,
            timeout=15,
            check=False,
        )
        self.assertGreaterEqual(len(proc.stdout), 4)
        length = struct.unpack("<I", proc.stdout[:4])[0]
        reply = json.loads(proc.stdout[4:4 + length].decode("utf-8"))
        self.assertFalse(reply["ok"])
        self.assertNotIn("sk-topsecret-999999", json.dumps(reply))


class PipelineAndLayoutTests(unittest.TestCase):
    def test_normalize_definition_en(self):
        self.assertEqual(normalize_definition_en("To make something hard to see."), "to make something hard to see")
        self.assertEqual(normalize_definition_en("A shortage of shade."), "a shortage of shade")
        self.assertEqual(normalize_definition_en("British English usage."), "British English usage")
        self.assertEqual(normalize_definition_en("**bold** term."), "bold term")

    def test_align_segments_handles_curly_quotes_and_spaces(self):
        para = "The city’s new “cooling plan”   will begin in June. Residents cheered."
        segs = [
            ("main", "The city's new \"cooling plan\" will begin"),
            ("blue", " in June."),
        ]
        aligned, verbatim = align_segments(segs, para)
        self.assertEqual(verbatim, "".join(t for _, t in aligned))
        self.assertIn(verbatim, para)

    def test_select_analyses_deduplicates_after_merge(self):
        cands = [
            Analysis(1, [("main", "A" * 40 + ".")], "c", "core", [], "m", 4),
            Analysis(2, [("main", "B" * 40 + ".")], "c", "core", [], "m", 5),
            Analysis(3, [("main", "C" * 40 + ".")], "c", "core", [], "m", 3),
        ]
        display = {1: 1, 2: 1, 3: 2}
        chosen = select_analyses(cands, display, 3)
        self.assertEqual([a.id for a in chosen], [2, 3])

    def test_tectonic_retry_heuristic(self):
        self.assertTrue(should_retry_tectonic_online("error: file `lettrine.sty' not found in cache"))
        self.assertTrue(should_retry_tectonic_online("! LaTeX Error: File `tikz.sty' not found."))
        self.assertTrue(should_retry_tectonic_online("cannot fetch bundle while --only-cached is active"))
        self.assertFalse(should_retry_tectonic_online("! Undefined control sequence.\nl.12 \\BogusCmd"))
        self.assertTrue(should_retry_tectonic_online("", timed_out=True))

    def test_adjust_layout_attributes_sidebar_overflow(self):
        log = (
            "(./reading-sidebar.tex\n"
            "Overfull \\hbox (6.4pt too wide) in paragraph at lines 4--4\n"
            ")\n"
        )
        body = "\\ReadingParagraph{}{Hello}\n"
        sidebar = "\n\n\n\\EditionVocab{longword}{}{n.}{}{}{}{}{}{}\n"
        plan = adjust_layout(LayoutPlan(), log, body, sidebar)
        self.assertEqual(plan.columns, "notes")
        warnings = describe_warnings(log + "Missing character: There is no 喆 in font FandolSong!\n")
        self.assertEqual(len(warnings), 2)

    def test_sidebar_pages_prioritizes_current_page_and_caps_carry(self):
        def v(name, imp):
            return Vocabulary(name, name, "", "n.", "d", "", "", "", "", importance=imp)

        # Page 1 has 5 cards of height 40 each (capacity 100 -> fits 2, overflows 3).
        # Page 2 has 1 card of height 35 (leaves 65 -> at most 1 carried card fits, and must be imp >= 4).
        cards = [v(f"p1_{i}", 5 if i < 4 else 3) for i in range(5)] + [v("p2_low", 2)]
        positions = {1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 2, "end": 2}
        metrics = {0: 100, 1: 40, 2: 40, 3: 40, 4: 40, 5: 40, 6: 35}
        pages, carried = sidebar_pages(cards, positions, metrics)
        self.assertEqual(pages[1], [1, 2])
        # Current-page card 6 MUST be kept even though imp=2 < carried imp=5.
        self.assertIn(6, pages[2])
        # Exactly one high-importance carried card fits alongside card 6 (35 + 40 = 75 <= 100).
        self.assertEqual(pages[2], [3, 6])
        self.assertEqual(carried, {3: 1})

    def test_make_latex_and_exporters(self):
        article = Article(
            title="Cooling Cities",
            deck="How shade helps commuters",
            publisher="Northbridge Review",
            section="Cities",
            date="2026-11-14",
            author="Alex Chen",
            url="https://example.com/cooling",
            blocks=[
                Paragraph(1, "Planners observed a scarcity of shade across exposed streets and tested modular canopies for older riders."),
                "Next steps",
                Paragraph(2, "Shade saves lives during heatwaves.", True, "quote"),
                Paragraph(3, "Move benches closer to transit stops.", True, "list_item", "1."),
            ],
        )
        word = Vocabulary(
            surface="scarcity", term="scarcity", ipa="ˈskersəti", pos="n.",
            definition="稀缺，不足", synonym="shortage",
            example="Water scarcity worsened.", example_zh="水资源短缺加剧。",
            note="此处强调遮阴处整体匮乏。", definition_en="a state of being in short supply",
            importance=5, usage="a scarcity of sth",
        )
        notes = {
            -1: Notes("城市降温", []),
            0: Notes("遮阴如何帮助通勤者", []),
            1: Notes("规划人员发现街道遮阴稀缺。", [word]),
            2: Notes("热浪期间遮阴能挽救生命。", []),
            3: Notes("把长椅移近公交站。", []),
        }
        guide = StudyGuide(
            "城市降温",
            [("背景", [OutlinePoint(1, "遮阴稀缺", "说明问题。")]),
             ("措施", [OutlinePoint(3, "具体做法", "给出方案。")])],
            [("翻译题一", "scarcity of", "There is a scarcity of affordable housing in the city.")],
        )
        analyses = [Analysis(1, [("main", "Planners observed a scarcity of shade across exposed streets.")], "ctx", "core", ["d1"], "译意", 5)]
        settings = Settings(paper="b5", density="standard", answer_placement="end")
        tex, layout, cards, display = make_latex(
            Path("."), article, notes, analyses, ("城市降温", "遮阴如何帮助通勤者"),
            LayoutPlan(), guide=guide, highlights={1}, settings=settings,
        )
        self.assertIn(r"\EditionPaper{176}{250}", tex)
        self.assertIn(r"\EditionAnalysisLegend", tex)
        self.assertIn(r"\EditionEndAnswers", tex)
        self.assertIn(r"\EditionQuote", tex)
        self.assertIn(r"\EditionListItem{1.}", tex)
        self.assertIn(r"\pdfbookmark[1]{正文}{sec:body}", tex)
        self.assertIn(r"\label{EditionLastPage}", tex)
        self.assertEqual(display[3], 3)

        tsv = render_anki_tsv(article, cards)
        self.assertIn("#separator:tab", tsv)
        self.assertIn("scarcity\t/ˈskersəti/\tn.\t稀缺，不足", tsv)

        md = render_markdown(article, notes, analyses, ("城市降温", "遮阴如何帮助通勤者"), guide, cards, display)
        self.assertIn("author: \"Alex Chen\"", md)
        self.assertIn("## 写作练习参考译文", md)

    def test_parse_enrichment_dedup_and_synonym_cap(self):
        batch = [Paragraph(1, "The council’s canopy sheltered commuters from extreme heat during the trial.")]
        raw = {
            "title_zh": "标题", "deck_zh": "", "title_vocabulary": [], "deck_vocabulary": [],
            "paragraphs": [{
                "id": 1, "translation": "市议会的遮阳篷为通勤者遮阳。",
                "vocabulary": [
                    {
                        "surface": "canopy", "term": "canopy", "ipa": "/ˈkænəpi/", "pos": "n.",
                        "definition": "遮阳篷。", "definition_en": "An overhead covering.",
                        "synonym": "this is way too long to be a real synonym",
                        "example": "", "example_zh": "", "usage": "", "note": "", "importance": 5,
                    },
                    {
                        "surface": "council's", "term": "council", "ipa": "", "pos": "noun",
                        "definition": "市议会", "definition_en": "", "synonym": "board",
                        "example": "", "example_zh": "", "usage": "", "note": "", "importance": 3,
                    },
                ],
            }],
            "analyses": [],
        }
        notes, _, _ = parse_enrichment(raw, batch, 1, 1, settings=Settings(level="ielts"))
        vocab = notes[1].vocabulary
        self.assertEqual(len(vocab), 2)
        self.assertEqual(vocab[0].surface, "council’s")  # aligned curly apostrophe
        self.assertEqual(vocab[1].definition, "遮阳篷")
        self.assertEqual(vocab[1].definition_en, "an overhead covering")
        self.assertEqual(vocab[1].synonym, "")  # overly verbose clause stripped

    def test_parse_study_guide_accepts_one_to_three_exercises(self):
        data = {
            "map_title": "主题",
            "outline": [{"label": "分支", "points": [{"end_paragraph": 2, "label": "要点", "summary": "总结"}]}],
            "exercises": [{"prompt_zh": "题", "cue": "cue", "answer_en": "This is a valid seven word answer."}],
        }
        guide = parse_study_guide(data, 2)
        self.assertIsNotNone(guide)
        self.assertEqual(len(guide.exercises), 1)


if __name__ == "__main__":
    unittest.main()
