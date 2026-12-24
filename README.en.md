# Foreign Press PDF

[中文说明](./README.md) · [Online Proof Preview](https://nunupull.github.io/foreign-press-pdf/) · [Latest Windows Release](https://github.com/nunupull/foreign-press-pdf/releases/latest) · [Sample PDF](./examples/sample.pdf)

Foreign Press PDF is an open-source Chrome/Edge extension and local Python + LaTeX/Tectonic host that converts English long-form web articles or pasted Markdown/plain text into printable bilingual reading handouts.

All API calls go directly from your machine to the model provider you configure (BYOK), local Ollama, or a logged-in local Codex CLI process. Image encoding, two-pass LaTeX layout, Anki export, and PDF saving run locally with no relay server.

## What It Produces

- **Document-consistent bilingual reading pages**: Before batching paragraphs, the host extracts a full-article summary, register, and unified terminology glossary so key terms and phonetic accents (US or UK IPA) stay consistent from first paragraph to last.
- **Two-pass page-aligned margin vocabulary**: Two XeLaTeX/Tectonic passes measure actual page and card heights so terms stay anchored on the page where they appear (carrying over at most two high-priority overflow cards with explicit page badges rather than cascading across the whole handout).
- **Layout presets for paper and tablets**: Switch between handwriting-friendly generous leading, balanced reading, and compact print density across A4, B5, and 3:4 tablet aspect ratios, with optional Chinese translation or English definition toggles and automatic PDF bookmarks.
- **Post-reading review appendix**: Generates paragraph-indexed structural summaries, a color-coded mind map, translation exercises with writing lines, and layered difficult-sentence breakdowns with answer keys placed at the end by default.
- **Companion plaintext exports**: Optionally writes Anki vocabulary cards (`.tsv`), bilingual Markdown (`.md`), and LaTeX source (`.tex`) alongside every PDF.

## Supported Model Interfaces

| Preset | Protocol / Base URL | Default Model | Notes |
| --- | --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` | OpenAI-compatible, supports server prefix caching |
| OpenAI | `https://api.openai.com/v1` | `gpt-4.1-mini` | Strict JSON Schema with automatic fallback |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta` | `gemini-2.5-flash` | Native `responseSchema` |
| Anthropic Claude | `https://api.anthropic.com/v1` | `claude-sonnet-4-5` | Messages API with system prompt caching |
| OpenRouter | `https://openrouter.ai/api/v1` | `openai/gpt-4.1-mini` | Multi-provider OpenAI-compatible gateway |
| SiliconFlow | `https://api.siliconflow.cn/v1` | `deepseek-ai/DeepSeek-V3` | OpenAI-compatible |
| Ollama (Local) | `http://127.0.0.1:11434/v1` | `qwen3:8b` | Local inference, no API key or `OLLAMA_ORIGINS` needed |
| Codex CLI | Local `codex` process | Default or custom | Reuses local ChatGPT login |

## Quick Install (Windows 10/11 x64)

1. Download `foreign-press-pdf-*-chrome-win64.zip` from [Releases](https://github.com/nunupull/foreign-press-pdf/releases/latest) and extract it to a permanent folder (the bundle ships portable Python and Tectonic).
2. Double-click `setup-win.cmd` to register the Native Messaging host for Chrome and Edge (no admin privileges required).
3. Load the unpacked `extension` directory in `chrome://extensions` or `edge://extensions`.
4. Open extension Settings, choose a provider preset, enter your API key (or select Ollama / Codex CLI), test the connection, and save.

## Offline CLI Reproduction

Reproduce the repository sample handout offline with zero model calls:

```powershell
python .\host\cli.py .\tests\fixtures\sample_bundle.json --from-bundle -o .\examples\sample.pdf
```

Run tests:

```powershell
python -m unittest discover -s tests -v
node --test tests/test_extension.mjs
```

## Related Local-First Tools

- [ContextFlow](https://github.com/nunupull/contextflow) — In-browser bilingual web reading & local wordbook
- [SubFlow](https://github.com/nunupull/subflow) — Live video ASR & semantic bilingual subtitles
- [Cure](https://github.com/nunupull/cure) — Spatial canvas & continuous manuscript writer
- [Meteor Studio](https://github.com/nunupull/meteor-studio) — 32-stage Web Audio PEQ & blind-test studio

## License

MIT License. Bundled third-party runtimes follow their respective licenses documented in [THIRD_PARTY.md](./THIRD_PARTY.md).
