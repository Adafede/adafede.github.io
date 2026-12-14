"""Blog post content migration."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from scripts.build.content import paths
from scripts.build.content.entities import normalize_authors, resolve_metadata_files
from scripts.build.content.frontmatter import (
    FILENAME_RE,
    Metadata,
    compact,
    normalize_doi,
    normalize_license,
    optional_str,
    prune,
    split_frontmatter,
)
from scripts.build.content.markdown import prune_stale_markdown, write

logger = logging.getLogger(__name__)


def pdf_available(slug: str) -> bool:
    """True when Quarto has already rendered and staged this post's PDF."""
    return (paths.BUILD_ASSETS_DIR / "posts" / f"{slug}.pdf").exists()


def build_frontmatter(
    meta: Metadata,
    slug: str,
    date_hint: str | None,
    pdf_slug: str | None = None,
) -> Metadata:
    """Build normalized Eleventy post frontmatter from Quarto post metadata."""
    authors = normalize_authors(meta)

    affiliations_meta = meta.get("affiliations") or []
    if isinstance(affiliations_meta, dict):
        affiliations_meta = [affiliations_meta]
    affiliations = [
        compact(
            {
                "id": a.get("id"),
                "name": a.get("name"),
                "ror": optional_str(a.get("ror")),
                "qid": optional_str(a.get("qid")),
            },
        )
        for a in affiliations_meta
        if isinstance(a, dict) and a.get("id")
    ]

    date_value = meta.get("date") or date_hint

    out: dict[str, Any] = {
        "title": meta.get("title") or str(slug or "").replace("_", " ").title(),
        "pubDate": date_value,
        "tags": list(meta.get("categories") or []),
        "authors": authors,
        "affiliations": affiliations,
        "rdfaType": meta.get("rdfaType") or "BlogPosting",
    }

    if meta.get("description"):
        out["description"] = str(meta["description"])
    license_obj = normalize_license(meta.get("license") or meta.get("creative_commons"))
    if license_obj:
        out["license"] = license_obj
    doi_value = normalize_doi(meta.get("doi"))
    if doi_value:
        out["doi"] = doi_value
    if meta.get("updated"):
        out["updatedDate"] = meta["updated"]
    if meta.get("image"):
        out["image"] = str(meta["image"])
    if meta.get("draft"):
        out["draft"] = True

    if pdf_slug and pdf_available(pdf_slug):
        out["pdf"] = f"/posts/{pdf_slug}.pdf"

    if (paths.POSTS_DIR / "references.bib").exists():
        out["bibliography"] = "../../../content/posts/references.bib"

    return prune(out)


def migrate_posts(clean: bool = False, out_dir: Path | None = None) -> int:
    """Migrate `content/posts/*.qmd` into `build/content/posts/*.md`."""
    target_dir = (paths.BUILD_CONTENT_DIR / "posts") if out_dir is None else out_dir
    target_dir.mkdir(parents=True, exist_ok=True)
    expected: set[Path] = set()
    written = 0

    for source in sorted(paths.POSTS_DIR.glob("*.qmd")):
        match = FILENAME_RE.match(source.stem)
        if not match:
            logger.warning("  - skipping %s (no date prefix)", source.name)
            continue
        date_hint, slug = match.groups()

        text = source.read_text(encoding="utf-8")
        meta, body = split_frontmatter(text)
        meta = {**resolve_metadata_files(meta, paths.POSTS_DIR), **meta}

        if not meta.get("author") and meta.get("authors_for_feed"):
            meta.setdefault("author", meta["authors_for_feed"])

        target = target_dir / f"{date_hint}_{slug}.md"
        if clean:
            target.unlink(missing_ok=True)
            continue
        write(
            target,
            build_frontmatter(meta, slug, date_hint, pdf_slug=f"{date_hint}_{slug}"),
            body,
            extra_depth=3,
        )
        expected.add(target)
        logger.info("  + %s", target.relative_to(paths.PROJECT_ROOT))
        written += 1

    if not clean:
        prune_stale_markdown(target_dir, expected)

    return written
