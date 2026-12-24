"""End-to-end article enrichment, layout planning, and LaTeX PDF compilation."""

from pathlib import Path
from tempfile import TemporaryDirectory

from compiler import (
    OFFLINE_TEX_PATTERNS,
    SYNTAX_TEX_PATTERNS,
    adjust_layout,
    build_pdf,
    compile_edition,
    compile_pdf,
    describe_warnings,
    find_tex,
    layout_issues,
    read_measurements,
    should_retry_tectonic_online,
    tex_engine_label,
)
from diagnostics import (
    MAX_LOG_BYTES,
    GenerationError,
    GenerationResult,
    RetryableBatchError,
    log_path,
    write_log,
)
from enrichment import (
    BATCH_PARAGRAPHS,
    BATCH_WORDS,
    PROGRESS_TTL,
    PROPER_STARTS,
    align_segments,
    analysis_limit_for,
    enrich_article,
    group_paragraphs,
    load_json_checkpoint,
    load_progress,
    model_string,
    normalize_definition_en,
    normalize_definition_zh,
    parse_brief,
    parse_enrichment,
    parse_study_guide,
    parse_vocabulary,
    prepare_article_brief,
    progress_folder,
    review_article_layout,
    save_progress,
    select_analyses,
)
from layout import make_latex
from providers import ProviderError, build_provider
from settings import Settings, redact


VERSION = "2.3.0"


def check_dependencies(settings=None, *, cancel_event=None):
    settings = settings or Settings()
    engine = find_tex()
    provider = build_provider(settings)
    try:
        provider_status = provider.check(cancel_event=cancel_event)
    except ProviderError as error:
        raise GenerationError(redact(str(error), settings)) from None
    return provider, engine, f"{provider_status} · {tex_engine_label(engine)}"


def generate_pdf(article, update, *, settings=None, cancel_event=None):
    settings = settings or Settings()
    update("connect")
    provider, engine, status_label = check_dependencies(settings, cancel_event=cancel_event)
    write_log(f"start job title={article.title[:48]!r} words={article.total_words} via={status_label}", settings=settings)
    progress = progress_folder()
    with TemporaryDirectory(prefix="reading-pdf-") as folder:
        work = Path(folder)
        notes, candidates, header, _ = enrich_article(
            article, provider, work, progress, settings, update, cancel_event=cancel_event,
        )
        plan, guide = review_article_layout(
            article, notes, provider, work, progress, settings, update, cancel_event=cancel_event,
        )
        _, _, _, display_numbers = make_latex(
            work, article, notes, [], header, plan, draft=True, settings=settings,
        )
        analyses = select_analyses(candidates, display_numbers, analysis_limit_for(article))
        update("compile", resources=False)
        result = build_pdf(
            article, notes, analyses, header, engine, work, update, plan,
            guide=guide, settings=settings, cancel_event=cancel_event,
        )
    write_log(f"done job bytes={len(result.pdf)} warnings={len(result.warning_messages)}", settings=settings)
    return result
