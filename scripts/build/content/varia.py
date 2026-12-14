"""Varia link-card migration."""

from __future__ import annotations

import logging
from pathlib import Path

from scripts.build.content import paths
from scripts.build.content.frontmatter import (
    Metadata,
    prune,
    split_frontmatter,
    strip_inline_markdown,
)
from scripts.build.content.markdown import prune_stale_markdown, write

logger = logging.getLogger(__name__)


def build_card_frontmatter(meta: Metadata) -> Metadata:
    """Build normalized frontmatter for a varia link-card entry."""
    out: Metadata = {
        "title": strip_inline_markdown(str(meta.get("title") or "")),
        "url": meta.get("url"),
        "tags": list(meta.get("categories") or []),
    }
    if meta.get("description"):
        out["description"] = strip_inline_markdown(str(meta["description"]).strip())
    if meta.get("image"):
        out["image"] = str(meta["image"])
    if meta.get("image-alt"):
        out["imageAlt"] = str(meta["image-alt"])
    return prune(out)


def migrate_varia(clean: bool = False) -> int:
    """Migrate `content/varia/**/*.qmd` into `build/content/varia/`."""
    written = 0
    varia_out_root = paths.BUILD_CONTENT_DIR / "varia"
    expected_varia: set[Path] = set()
    for source in sorted(paths.VARIA_DIR.rglob("*.qmd")):
        if source.name.startswith("_"):
            continue
        meta, body = split_frontmatter(source.read_text(encoding="utf-8"))
        group = source.parent.name
        frontmatter = build_card_frontmatter(meta)
        frontmatter["group"] = group
        target = varia_out_root / group / f"{source.stem}.md"
        target.parent.mkdir(parents=True, exist_ok=True)
        if clean:
            target.unlink(missing_ok=True)
            continue
        write(target, frontmatter, body, extra_depth=4)
        expected_varia.add(target)
        logger.info("  + %s", target.relative_to(paths.PROJECT_ROOT))
        written += 1

    if not clean:
        prune_stale_markdown(varia_out_root, expected_varia)
    return written
