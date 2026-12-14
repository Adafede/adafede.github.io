"""Talks and teaching event migration."""

from __future__ import annotations

import logging
from pathlib import Path

from scripts.build.content import paths
from scripts.build.content.entities import normalize_authors, resolve_metadata_files
from scripts.build.content.frontmatter import (
    FILENAME_RE,
    Metadata,
    normalize_doi,
    prune,
    split_frontmatter,
)
from scripts.build.content.markdown import prune_stale_markdown, write

logger = logging.getLogger(__name__)


def build_event_frontmatter(
    meta: Metadata,
    date_hint: str | None,
    kind: str,
) -> Metadata:
    """Build normalized frontmatter for a talk or teaching entry."""
    out: Metadata = {
        "title": meta.get("title"),
        "date": meta.get("date") or date_hint,
        "venue": meta.get("venue"),
        "location": meta.get("location"),
        "tags": list(meta.get("categories") or [kind]),
    }
    authors = normalize_authors(meta)
    if authors:
        out["authors"] = authors
        affil_ids = [a for author in authors for a in author.get("affiliationIds", [])]
        if affil_ids:
            out["affiliationIds"] = list(dict.fromkeys(affil_ids))
    for source_key, target_key in (
        ("title-lang", "titleLang"),
        ("venue-lang", "venueLang"),
    ):
        if meta.get(source_key):
            out[target_key] = str(meta[source_key])
    if meta.get("description"):
        out["description"] = str(meta["description"]).strip()
    if meta.get("url"):
        out["url"] = str(meta["url"])
    doi_value = normalize_doi(meta.get("doi"))
    if doi_value:
        out["doi"] = doi_value
    if meta.get("image"):
        out["image"] = str(meta["image"])
    return prune(out)


def migrate_events(clean: bool = False) -> int:
    """Migrate `content/talks/*.qmd` and `content/teaching/*.qmd`."""
    written = 0
    for source_dir, kind in (
        (paths.TALKS_DIR, "Talk"),
        (paths.TEACHING_DIR, "Teaching"),
    ):
        out_dir = paths.BUILD_CONTENT_DIR / source_dir.name
        out_dir.mkdir(parents=True, exist_ok=True)
        expected_events: set[Path] = set()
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
                build_event_frontmatter(meta, date_hint, kind),
                body,
                extra_depth=3,
            )
            expected_events.add(target)
            logger.info("  + %s", target.relative_to(paths.PROJECT_ROOT))
            written += 1
        if not clean:
            prune_stale_markdown(out_dir, expected_events)
    return written
