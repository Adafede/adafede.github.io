"""Post-render script for Quarto site generation.

Runs after Quarto renders the site to inject semantic annotations.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Iterable, Mapping
from pathlib import Path

# Add project root to path so `scripts` is importable as a package
root_dir = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root_dir))

from scripts.config import (
    JSON_FEED_FILE,
    LOG_LEVEL,
    PROJECT_ROOT,
    QMD_PATTERNS,
    RSS_FILE,
    SITE_DIR,
)
from scripts.infrastructure import (
    FileSystem,
    HtmlProcessor,
    YamlLoader,
    get_logger,
    setup_logging,
)
from scripts.services import AuthorService, CitoService, RorService
from scripts.utilities import (
    convert_rss_to_json_feed,
    enforce_website_spec,
    fix_accessibility,
    inject_cito_annotations_in_rss,
    inject_doi_in_rss,
    process_qmd_directory,
    run_pandoc_for_all_qmds,
)

logger = get_logger(__name__)


def process_articles_talks_teaching() -> int:
    """Process articles, talks, and teaching directories; return failure count."""
    logger.info("Processing articles, talks, and teaching directories")
    failures = 0

    # Process all QMD patterns except posts (handled separately with CiTO)
    for name, pattern in QMD_PATTERNS.items():
        if name == "posts":
            continue  # Posts handled in process_posts() with CiTO annotations
        try:
            logger.info(f"Processing {name}: {pattern}")
            process_qmd_directory(qmd_glob=pattern)
        except Exception:
            failures += 1
            logger.exception(f"Failed to process {name}")
    return failures


def process_posts(
    fs: FileSystem,
    cito_service: CitoService,
    author_service: AuthorService,
    ror_service: RorService,
    yaml_loader: YamlLoader,
) -> int:
    """Process all posts with CiTO, author, and ROR annotations."""
    logger.info("Processing posts")
    failures = 0

    # Find all post QMD files
    post_qmds = fs.find_posts("posts")
    logger.info(f"Found {len(post_qmds)} post QMD files")

    if not post_qmds:
        logger.warning("No post QMD files found - skipping post processing")
        return 0

    # Parse per-post CiTO annotations and inject each post's own annotations
    # into its HTML rather than merging across unrelated posts.
    all_citations: list[dict[str, set[str]]] = []
    for qmd_file in post_qmds:
        post_citations = cito_service.parse_citations_from_qmd(qmd_file)
        all_citations.append(post_citations)

        base_name = qmd_file.stem
        html_file = SITE_DIR / "posts" / f"{base_name}.html"

        if not html_file.exists():
            logger.warning(f"HTML not found for {qmd_file.name} at {html_file}")
            continue

        try:
            # Inject CiTO annotations scoped to this post
            _ = cito_service.inject_into_html(html_file, post_citations)

            # Inject ROR affiliations
            _ = ror_service.inject_into_html(qmd_file, html_file)

            # Inject author ORCID icons and Scholia links
            _ = author_service.inject_into_html(qmd_file, html_file)

        except Exception:
            failures += 1
            logger.exception(f"Failed to inject annotations for {qmd_file.name}")

    citation_properties = cito_service.merge_citations(all_citations)
    logger.info(f"Merged CiTO annotations for {len(citation_properties)} citations")

    # Process RSS and feeds
    failures += process_rss_and_feeds(post_qmds, citation_properties, yaml_loader)
    return failures


def process_rss_and_feeds(
    post_qmds: list[Path],
    citation_properties: Mapping[str, Iterable[str]],
    yaml_loader: YamlLoader,
) -> int:
    """Process RSS feed and convert to JSON feed; return failure count."""
    if not RSS_FILE.exists():
        logger.warning(f"RSS file not found at {RSS_FILE}")
        return 0

    logger.info("Processing RSS and JSON feeds")

    try:
        # Inject DOIs into RSS
        inject_doi_in_rss(
            rss_path=RSS_FILE,
            qmd_files=post_qmds,
            yaml_loader=yaml_loader,
        )

        # Inject CiTO annotations into RSS
        inject_cito_annotations_in_rss(
            rss_path=RSS_FILE,
            citation_properties=citation_properties,
        )

        # Convert to JSON Feed
        convert_rss_to_json_feed(
            rss_path=RSS_FILE,
            json_feed_path=JSON_FEED_FILE,
        )

        logger.info("RSS and JSON feeds processed successfully")
        return 0
    except Exception:
        logger.exception("Failed to process feeds")
        return 1


def postrender() -> None:
    """Main post-render orchestration function."""
    setup_logging(level=LOG_LEVEL)
    # PDF-only renders (`quarto render --to pdf`, driven by
    # scripts/site/render-pdfs.mjs) set PDF_ONLY=1. The post-render pipeline
    # here is HTML-centric (CiTO injection, RSS, a11y, website-spec, Pandoc PDF
    # pass) and is owned by Eleventy now — Quarto's LaTeX renderer already
    # produced the PDF. Short-circuit so a PDF build does not re-run all the
    # HTML preprocessing it does not need.
    if os.environ.get("PDF_ONLY"):
        logger.info("PDF_ONLY set — skipping HTML post-render processing.")
        return

    logger.info("Starting post-render processing")

    try:
        # Initialize infrastructure
        fs = FileSystem(PROJECT_ROOT)
        html_processor = HtmlProcessor()
        yaml_loader = YamlLoader()

        # Initialize services
        cito_service = CitoService(fs, html_processor)
        author_service = AuthorService(fs, html_processor, yaml_loader)
        ror_service = RorService(html_processor, yaml_loader)

        failures = 0

        # Step 1: Run Pandoc conversion for PDFs
        logger.info("Step 1: Running Pandoc conversions")
        failures += run_pandoc_for_all_qmds()

        # Step 2: Process articles, talks, and teaching
        logger.info("Step 2: Processing articles, talks, and teaching")
        failures += process_articles_talks_teaching()

        # Step 3: Process posts
        logger.info("Step 3: Processing posts")
        failures += process_posts(
            fs,
            cito_service,
            author_service,
            ror_service,
            yaml_loader,
        )

        # Step 4: Fix accessibility issues
        logger.info("Step 4: Fixing accessibility issues")
        html_files = list(SITE_DIR.glob("**/*.html"))
        try:
            fix_accessibility(html_files)
        except Exception:
            failures += 1
            logger.exception("Failed to fix accessibility issues")

        # Step 5: Enforce baseline website-spec metadata/discovery tags
        logger.info("Step 5: Enforcing website-spec metadata")
        try:
            enforce_website_spec(html_files, site_url="https://adafede.github.io")
        except Exception:
            failures += 1
            logger.exception("Failed to enforce website-spec metadata")

        if failures:
            logger.error("Post-render finished with %s error(s)", failures)
            sys.exit(1)

        logger.info("Post-render processing completed successfully")

    except Exception:
        logger.exception("Post-render failed")
        sys.exit(1)


if __name__ == "__main__":
    postrender()
