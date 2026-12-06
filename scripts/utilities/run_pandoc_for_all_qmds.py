"""Pandoc PDF generator for QMD posts."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

# Add project root to path so `scripts` is importable as a package
PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

from scripts.infrastructure import FileSystem, get_logger
from scripts.services.pdf_service import fix_image_paths_in_md

logger = get_logger(__name__)

# Anchored to the project root rather than left relative. Quarto invokes this
# with the project root as the working directory, so a relative path resolved
# there by luck; every one of these silently resolved somewhere else, and the
# failure was a "Bibliography not found" warning followed by Pandoc being handed
# paths that do not exist.
POSTS_DIR = PROJECT_ROOT / "posts"
SITE_POSTS_DIR = PROJECT_ROOT / "_site" / "posts"
BIBLIOGRAPHY_FILE = PROJECT_ROOT / "posts" / "references.bib"
CSL_FILE = PROJECT_ROOT / "journal-of-cheminformatics.csl"

PANDOC_FILTERS = [
    PROJECT_ROOT / "filters" / "extract-cito.lua",
    PROJECT_ROOT / "filters" / "insert-cito-in-ref.lua",
]


def build_pandoc_command(md_path: Path, pdf_path: Path) -> list[str]:
    """Build the Pandoc command-line for converting *md_path* to *pdf_path*."""
    return [
        "pandoc",
        str(md_path),
        "--to=pdf",
        f"--bibliography={BIBLIOGRAPHY_FILE}",
        f"--lua-filter={PANDOC_FILTERS[0]}",
        "--citeproc",
        f"--lua-filter={PANDOC_FILTERS[1]}",
        f"--csl={CSL_FILE}",
        "-o",
        str(pdf_path),
    ]


def convert_md_to_pdf(md_path: Path, pdf_path: Path) -> bool:
    """Run Pandoc to convert *md_path* to *pdf_path*. Returns ``True`` on success."""
    cmd = build_pandoc_command(md_path, pdf_path)
    logger.debug(f"Running: {' '.join(cmd)}")

    try:
        _ = subprocess.run(
            cmd,
            cwd=PROJECT_ROOT,
            check=True,
            capture_output=True,
            text=True,
        )
        logger.info(f"Generated PDF: {pdf_path.name}")
        return True
    except subprocess.CalledProcessError as e:
        logger.error(f"Pandoc failed for {md_path.name}: {e.stderr}")
        return False
    except FileNotFoundError:
        logger.error("Pandoc not found. Please install Pandoc.")
        return False


def run_pandoc_for_all_qmds() -> int:
    """Convert all QMD posts' generated Markdown to PDF via Pandoc; return fail count."""
    fs = FileSystem(PROJECT_ROOT)

    qmd_files = fs.find_posts("posts")
    if not qmd_files:
        logger.warning(f"No QMD files found in {POSTS_DIR}")
        return 0

    logger.info(f"Converting {len(qmd_files)} posts to PDF")

    if not fs.exists(BIBLIOGRAPHY_FILE):
        logger.warning(f"Bibliography not found: {BIBLIOGRAPHY_FILE}")
    if not fs.exists(CSL_FILE):
        logger.warning(f"CSL file not found: {CSL_FILE}")

    success_count = 0
    skip_count = 0
    fail_count = 0

    for qmd_file in qmd_files:
        base_name = qmd_file.stem
        md_path = SITE_POSTS_DIR / f"{base_name}.md"
        pdf_path = SITE_POSTS_DIR / f"{base_name}.pdf"

        if not fs.exists(md_path):
            logger.debug(f"Skipping {qmd_file.name}: markdown not found at {md_path}")
            skip_count += 1
            continue

        # Fix ../images/... → _site/images/... before converting
        bak_path = fix_image_paths_in_md(md_path)
        try:
            if convert_md_to_pdf(md_path, pdf_path):
                success_count += 1
            else:
                fail_count += 1
        finally:
            if bak_path is not None:
                bak_path.unlink(missing_ok=True)

    logger.info(
        "PDF generation summary: success=%s, skipped=%s, failed=%s",
        success_count,
        skip_count,
        fail_count,
    )
    return fail_count


if __name__ == "__main__":
    run_pandoc_for_all_qmds()
