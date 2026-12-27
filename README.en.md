<div align="center">
  <img src="extension/icons/icon-128.png" width="72" height="72" alt="Foreign Press PDF icon">
  <h1>Foreign Press PDF</h1>
  <p>Convert English long-form web articles or pasted Markdown/plain text into printable bilingual LaTeX study-guide PDFs with two-pass page-aligned margin vocabulary, mind maps, and sentence analysis.</p>
  <p><a href="./README.md">简体中文</a> · <a href="https://nunupull.github.io/foreign-press-pdf/">Online Proof Preview</a> · <a href="https://github.com/nunupull/foreign-press-pdf/releases/latest">Latest Windows Release</a> · <a href="./examples/sample.pdf">Sample PDF</a> · <a href="./llms.txt">llms.txt</a> · <a href="./llms-full.txt">llms-full.txt</a></p>
</div>

Foreign Press PDF is an open-source (MIT) Chrome and Microsoft Edge Manifest V3 extension paired with a zero-dependency local Python native messaging host and two-pass XeLaTeX/Tectonic typesetting engine. It turns long-form essays from major English publications or pasted text into print-ready and tablet-annotation bilingual PDF handouts with unified terminology, page-anchored margin glossaries, structural mind maps, and companion Anki `.tsv` / Markdown `.md` / `.tex` exports.

All model API requests go directly from your local machine to your configured provider (BYOK), local Ollama, or a logged-in local Codex CLI process. Image encoding, two-pass LaTeX compilation, Anki generation, and PDF saving execute locally with no relay server or subscription paywall.

<table>
  <tr>
    <th width="33%">Bilingual Text, Figures &amp; Same-Page Margin Vocabulary</th>
    <th width="33%">Paragraph Logic, Writing Lines &amp; TikZ Mind Map</th>
    <th width="33%">Layered Sentence Analysis &amp; End-of-Handout Key</th>
  </tr>
  <tr>
    <td><a href="docs/images/reading.png"><img src="docs/images/reading.png" alt="First page of a Foreign Press PDF study handout showing bilingual paragraphs and hero figure on the left aligned with same-page margin vocabulary cards on the right"></a></td>
    <td><a href="docs/images/study-guide.png"><img src="docs/images/study-guide.png" alt="Post-reading review page showing paragraph-indexed structural summary, writing practice lines, and a self-measuring color-coded TikZ mind map"></a></td>
    <td><a href="docs/images/analysis.png"><img src="docs/images/analysis.png" alt="Difficult sentence breakdown page with color legend, layered grammatical parsing, and spoiler-free reference translations placed at the end"></a></td>
  </tr>
</table>

Screenshots above are generated directly from the offline sample bundle (`tests/fixtures/sample_bundle.json`) with zero external model calls.

## Why This Project Exists

Deep close-reading of long-form essays from publications such as *Financial Times*, *The Economist*, *Bloomberg*, *The New York Times*, or *Nature* on paper or a tablet exposes three structural gaps in existing tools:

1. **Browser print-to-PDF preserves web clutter and cannot typeset margin glossaries.** Printing a webpage directly carries navigation banners, broken page splits, and awkward column widths, with no bilingual alignment or vocabulary notes anchored beside the exact paragraph where a term appears.
2. **Naive vocabulary sidebars cascade out of sync across pages.** Placing every extracted word in one continuous side column causes dense opening pages to push Page 1 vocabulary onto Pages 2 and 3, forcing readers to flip back and forth while annotating.
3. **Copy-pasting into word processors or generic clippers drops structure and repeats prompts.** Manual formatting takes tens of minutes per essay, while stateless paragraph-by-paragraph translation breaks terminology and phonetic consistency between the introduction and conclusion.

Foreign Press PDF resolves this pipeline locally: a self-contained declarative extractor prunes clutter across 15 press layouts (`~7.5 ms` P50 on a `3,192`-node `10x` article DOM), locks full-article terminology and US/UK IPA accents inside a byte-identical static system-prompt prefix for server-side Prefix Cache hits, and runs two XeLaTeX/Tectonic passes (`\zsavepos` height measurement) so margin vocabulary remains aligned to its source page.

### How It Compares

| Dimension | Browser Print-to-PDF | Generic Web Clippers & Readers | Manual Word / Docs Formatting | Foreign Press PDF |
| --- | --- | --- | --- | --- |
| Bilingual layout & typography | Single-language webpage dump | Screen-oriented HTML reflow | Manual copy-paste and layout | Two-pass XeLaTeX/Tectonic print typography in A4, B5, and 3:4 tablet formats across 3 density presets |
| Same-page margin vocabulary | None | End-of-article word list or none | Manual side boxes that drift on edit | Two-pass `\zsavepos` height measurement keeps current-page terms first; carries over at most 2 high-priority cards with explicit `P` page badges |
| Terminology & IPA consistency | N/A | Isolated paragraph calls | Manual glossary checking | Full-article brief, register, terminology glossary, and US/UK IPA locked in a static Prefix Cache system prompt |
| Post-reading review & exports | Static PDF only | Bookmark or Markdown clip | Manual flashcards & diagrams | Auto-measured TikZ Bezier mind map, paragraph-indexed logic summary, translation lines, layered sentence breakdown, plus Anki `.tsv`, `.md`, and `.tex` |
| Data handling & model cost | Local browser print | Often cloud account or subscription | Local manual effort | 100% local Python host + BYOK direct calls, local Ollama (no `OLLAMA_ORIGINS` needed), or Codex CLI |

## What It Produces

- **Document-consistent bilingual reading pages**: Before batching paragraphs, the host extracts a full-article summary, register, and unified terminology glossary so key terms and phonetic accents (US or UK IPA) stay consistent from first paragraph to last across 4 vocabulary tiers (CET-4, CET-6/Postgrad, IELTS/TOEFL, GRE).
- **Two-pass page-aligned margin vocabulary**: Pass 1 measures exact paragraph page numbers and vocabulary card heights via `\zsavepos`; Pass 2 places current-page terms first and carries over at most 2 high-priority overflow cards (`importance >= 4`) to the next page with explicit `P<page>` origin badges, preventing whole-document sidebar drift.
- **Layout presets for paper and tablets**: Switch between generous handwriting-annotation leading, balanced reading, and compact print density across A4, B5, and 3:4 tablet aspect ratios, with optional Chinese translation or English definition toggles and automatic PDF bookmarks.
- **Post-reading review appendix**: Generates paragraph-indexed structural summaries, a self-measuring color-coded TikZ Bezier mind map that prevents multi-line overlap, translation exercises with writing lines, and layered difficult-sentence breakdowns with answer keys placed at the end by default.
- **Resilient queue & companion plaintext exports**: Background queue guarded by an explicit state machine and monotonic generation lock (`genId`) supports multi-article queueing, cancellation with child-process cleanup, restart recovery, and companion exports to Anki `.tsv`, bilingual `.md`, and `.tex` source.

## Supported Model Interfaces

| Preset | Protocol / Base URL | Default Model | Notes |
| --- | --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` | OpenAI-compatible, supports server prefix caching |
| OpenAI | `https://api.openai.com/v1` | `gpt-4.1-mini` | Strict JSON Schema with automatic fallback |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta` | `gemini-2.5-flash` | Native `responseSchema`; disables redundant thinking budget for fast structured JSON |
| Anthropic Claude | `https://api.anthropic.com/v1` | `claude-sonnet-4-5` | Messages API with system prompt caching |
| OpenRouter | `https://openrouter.ai/api/v1` | `openai/gpt-4.1-mini` | Multi-provider OpenAI-compatible gateway |
| SiliconFlow | `https://api.siliconflow.cn/v1` | `deepseek-ai/DeepSeek-V3` | OpenAI-compatible |
| Ollama (Local) | `http://127.0.0.1:11434/v1` | `qwen3:8b` | Local Python host calls Ollama directly; no API key or `OLLAMA_ORIGINS` needed |
| Codex CLI | Local `codex` process | Default or custom | Reuses local ChatGPT login |

## Quick Install (Windows 10/11 x64)

1. Download `foreign-press-pdf-*-chrome-win64.zip` from [Releases](https://github.com/nunupull/foreign-press-pdf/releases/latest) and extract it to a permanent folder (the bundle ships portable Python and Tectonic—no system Python, Node.js, or TeX Live required).
2. Double-click `setup-win.cmd` to register the Native Messaging host for Chrome and Edge (no admin privileges required).
3. Load the unpacked `extension` directory in `chrome://extensions` or `edge://extensions`.
4. Open extension Settings, choose a provider preset, enter your API key (or select Ollama / Codex CLI), test the connection, and save.

## Offline CLI Reproduction & Verification

Reproduce the repository sample handout offline with zero model calls:

```powershell
python .\host\cli.py .\tests\fixtures\sample_bundle.json --from-bundle -o .\examples\sample.pdf
```

Run tests and release gate:

```powershell
python -m unittest discover -s tests -v
node --test tests/test_extension.mjs
node scripts/check-release.mjs
```

## FAQ & Troubleshooting

| Question / Symptom | Resolution |
| --- | --- |
| How does Foreign Press PDF keep margin vocabulary aligned to the exact page where each word appears? | Pass 1 compiles a draft run using `\zsavepos` to measure exact paragraph page numbers and card heights; Pass 2 prioritizes current-page terms and caps carry-over from the preceding page at 2 high-priority cards tagged with `P<page>`. |
| Why does the extension report that it cannot connect to the local native host? | Re-run `setup-win.cmd` from the exact folder whose `extension` directory is loaded in Chrome or Edge, then click Check Connection in Settings. |
| Why is the first PDF build slower than subsequent articles? | On first run, Tectonic downloads missing LaTeX packages and fonts (including `tikz.sty`) into its local cache. Subsequent builds reuse the cache and reuse completed article briefs for 24 hours on retry. |
| Do I need `OLLAMA_ORIGINS=*` when using local Ollama? | No. Requests are sent directly from the local Python host rather than browser content scripts, so Ollama works out of the box with no CORS overrides. |
| Where are build logs stored and do they contain API keys? | Detailed typesetting and compilation diagnostics are written to `%LOCALAPPDATA%\foreign-press-pdf\host.log` with all API keys stripped. |

## Related Local-First Workflow Tools

Part of a unified suite of single-purpose, local-first MIT tools indexed at [nunupull.github.io](https://nunupull.github.io/):

| Workflow Stage | Project | Role |
| --- | --- | --- |
| Online Web Reading | [ContextFlow](https://github.com/nunupull/contextflow) | Document-aware bilingual web translation, formula preservation & local wordbook |
| Foreign Video & Lectures | [SubFlow](https://github.com/nunupull/subflow) | Live tab ASR, fragmented auto-caption semantic merging & local media bilingual subtitles |
| Printable Study Handouts | **Foreign Press PDF** (this repo) | Two-pass LaTeX bilingual study PDFs with page-aligned vocabulary, mind maps & Anki `.tsv` |
| Offline Paper & Book Scanning | [OrthoScan](https://github.com/nunupull/ortho-scan) | Zero-dependency physical-optics 3D desk crop, ARAP flatten, deshadow & spectral unmix to `~34 KB` searchable MRC PDF |
| Spatial Research & Writing | [Cure](https://github.com/nunupull/cure) | Local-first (`node:sqlite` WAL + Yjs) spatial whiteboard synced live with continuous manuscripts |
| Desktop Audio Engineering | [Meteor Studio](https://github.com/nunupull/meteor-studio) | 32-stage double-precision PEQ, loudness-matched blind testing & Equalizer APO bridge |

## License

MIT License. Bundled third-party runtimes follow their respective licenses documented in [THIRD_PARTY.md](./THIRD_PARTY.md).
