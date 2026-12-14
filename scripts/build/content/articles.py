"""Academic articles, thesis, affiliations registry, and profiles migration."""

from __future__ import annotations

import json
import logging
from pathlib import Path

from scripts.build.content import paths
from scripts.build.content.entities import normalize_authors, resolve_metadata_files
from scripts.build.content.frontmatter import (
    FILENAME_RE,
    Metadata,
    clean_abstract,
    normalize_doi,
    normalize_url,
    optional_str,
    prune,
    split_frontmatter,
    strip_inline_markdown,
)
from scripts.build.content.markdown import prune_stale_markdown, write

logger = logging.getLogger(__name__)

ARTICLE_GROUPS = {
    "first": "first",
    "shared": "shared",
    "co": "co",
}


def build_article_frontmatter(
    meta: Metadata,
    group: str,
    date_hint: str | None,
) -> Metadata:
    """Build normalized frontmatter for an academic article or thesis entry."""
    authors = normalize_authors(meta)
    out: Metadata = {
        "title": strip_inline_markdown(
            str(meta.get("title") or "").replace("\n  ", " "),
        ),
        "group": group,
        "venue": strip_inline_markdown(str(meta["venue"]))
        if meta.get("venue")
        else None,
        "date": meta.get("date") or date_hint,
        "doi": normalize_doi(meta.get("doi")),
        "qid": optional_str(meta.get("qid")),
        "url": normalize_url(meta.get("url")),
        "tags": list(meta.get("categories") or []),
        "authors": authors,
        "abstract": clean_abstract(meta.get("abstract")) or None,
    }
    if meta.get("image"):
        out["image"] = str(meta["image"])
    if meta.get("image-alt"):
        out["imageAlt"] = str(meta["image-alt"])
    return prune(out)


def migrate_articles(clean: bool, affils_all: dict[str, Metadata]) -> int:
    """Migrate article and thesis entries plus the affiliation JSON registry."""
    written = 0
    expected_articles: set[Path] = set()
    out_root = paths.BUILD_CONTENT_DIR / "articles"
    out_root.mkdir(parents=True, exist_ok=True)

    for group, rel in ARTICLE_GROUPS.items():
        source_dir = paths.ARTICLES_DIR / rel
        out_dir = out_root / group
        out_dir.mkdir(parents=True, exist_ok=True)

        for source in sorted(source_dir.glob("*.qmd")):
            meta, body = split_frontmatter(source.read_text(encoding="utf-8"))
            meta = {**resolve_metadata_files(meta, source_dir), **meta}
            match = FILENAME_RE.match(source.stem)
            date_hint = match.group(1) if match else None

            target = out_dir / f"{source.stem}.md"
            if clean:
                target.unlink(missing_ok=True)
                continue
            write(
                target,
                build_article_frontmatter(meta, group, date_hint),
                body,
                extra_depth=4,
            )
            expected_articles.add(target)
            logger.info("  + %s", target.relative_to(paths.PROJECT_ROOT))
            written += 1

    thesis = paths.ARTICLES_DIR / "thesis.qmd"
    if thesis.exists():
        meta, body = split_frontmatter(thesis.read_text(encoding="utf-8"))
        meta = {**resolve_metadata_files(meta, paths.ARTICLES_DIR), **meta}
        out_dir = out_root / "thesis"
        out_dir.mkdir(parents=True, exist_ok=True)
        target = out_dir / "thesis.md"
        if not clean:
            write(
                target,
                build_article_frontmatter(meta, "thesis", meta.get("date")),
                body,
                extra_depth=4,
            )
            expected_articles.add(target)
            logger.info("  + %s", target.relative_to(paths.PROJECT_ROOT))
            written += 1
        elif target.exists():
            target.unlink()

    if not clean:
        prune_stale_markdown(out_root, expected_articles)

    registry = [
        {
            "id": aid,
            "name": entry.get("name"),
            "ror": optional_str(entry.get("ror")),
            "qid": optional_str(entry.get("qid")),
        }
        for aid, entry in sorted(affils_all.items())
        if entry.get("name")
    ]
    registry_target = paths.BUILD_CONTENT_DIR / "affiliations.json"
    if not clean:
        registry_target.write_text(
            json.dumps(registry, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        logger.info("  + %s", registry_target.relative_to(paths.PROJECT_ROOT))
        written += 1
    elif registry_target.exists():
        registry_target.unlink()

    profiles = paths.ARTICLES_DIR / "profiles.qmd"
    if profiles.exists():
        meta, _ = split_frontmatter(profiles.read_text(encoding="utf-8"))
        target = paths.BUILD_CONTENT_DIR / "profiles.json"
        payload = {
            "qid": meta.get("qid"),
            "orcid": meta.get("orcid"),
            "scholar": meta.get("scholar"),
        }
        if not clean:
            target.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
            logger.info("  + %s", target.relative_to(paths.PROJECT_ROOT))
            written += 1
        elif target.exists():
            target.unlink()

    return written
