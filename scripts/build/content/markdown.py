"""Quarto-to-Eleventy Markdown body conversion and generated-file writers."""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
from pathlib import Path

from scripts.build import paths
from scripts.build.content.frontmatter import Metadata, dump_frontmatter

logger = logging.getLogger(__name__)

CODE_FENCE_RE = re.compile(r"^```\{([a-zA-Z0-9_]+)\}\s*$", re.MULTILINE)
QUARTO_OPTION_RE = re.compile(r"^#\|\s*.*\n?", re.MULTILINE)
REFS_DIV_RE = re.compile(r"\n:{3,}\s*\{#refs\}\s*:{3,}\s*\n")
NUMBERED_HEADING_RE = re.compile(r"^###\s+References\s*$", re.MULTILINE)
FENCED_BLOCK_RE = re.compile(
    r"^```[^\n]*\n.*?^```[ \t]*$",
    re.MULTILINE | re.DOTALL,
)
QUARTO_CELL_RE = re.compile(
    r"^```\{[a-zA-Z0-9_]+\}[ \t]*\n.*?^```[ \t]*$",
    re.MULTILINE | re.DOTALL,
)
ATTR_PAIR_RE = re.compile(r'([a-zA-Z_:][\w:.-]*)="([^"]*)"')
IMAGE_LINK_RE = re.compile(
    r"""(?P<attr>\]\(|src=")(?:\.\./)+(?:static/)?(?P<path>images/[^")\s]+)""",
)
SPAN_ATTRS_RE = re.compile(r"\[(?P<text>[^\[\]]+)\]\{(?P<attrs>[^{}]*)\}", re.DOTALL)


def absolutise_images(body: str) -> str:
    """Rewrite relative image links (`../static/images/...` or `../images/...`) to `/images/...`."""
    return IMAGE_LINK_RE.sub(lambda m: f"{m.group('attr')}/{m.group('path')}", body)


def _attrs_to_html(raw: str) -> str:
    out = [f'{key}="{value}"' for key, value in ATTR_PAIR_RE.findall(raw)]
    return (" " + " ".join(out)) if out else ""


def convert_span_attributes(body: str) -> str:
    """Convert Pandoc bracketed spans with attributes into HTML `<span>` tags."""

    def replace(match: re.Match[str]) -> str:
        text = match.group("text")
        attrs = _attrs_to_html(match.group("attrs"))
        inner = text.strip()
        if inner.startswith("*") and inner.endswith("*") and len(inner) > 2:
            inner = inner[1:-1]
        return f"<span{attrs}>{inner}</span>" if attrs else inner

    return SPAN_ATTRS_RE.sub(replace, body)


def transform_outside_fences(text: str, transform: Callable[[str], str]) -> str:
    """Apply `transform` to `text` while leaving fenced Markdown code blocks untouched."""
    fences: list[str] = []

    def _stash(match: re.Match[str]) -> str:
        fences.append(match.group(0))
        return f"\x00FENCE_{len(fences) - 1}\x00"

    updated = transform(FENCED_BLOCK_RE.sub(_stash, text))
    for idx, fence in enumerate(fences):
        updated = updated.replace(f"\x00FENCE_{idx}\x00", fence)
    return updated


def convert_body(body: str) -> str:
    """Rewrite Quarto/Pandoc-isms into plain Markdown."""

    def _clean_quarto_cell(match: re.Match[str]) -> str:
        lang = CODE_FENCE_RE.sub(r"```\1", match.group(0))
        return QUARTO_OPTION_RE.sub("", lang)

    body = QUARTO_CELL_RE.sub(_clean_quarto_cell, body)

    def _rewrite(chunk: str) -> str:
        chunk = QUARTO_OPTION_RE.sub("", chunk)
        chunk = REFS_DIV_RE.sub("\n", chunk)
        chunk = NUMBERED_HEADING_RE.sub("## References", chunk)
        chunk = convert_span_attributes(chunk)
        return absolutise_images(chunk)

    return transform_outside_fences(body, _rewrite).strip() + "\n"


def write(target: Path, frontmatter: Metadata, body: str) -> None:
    """Write a generated content file with normalized frontmatter and body."""
    target.write_text(
        dump_frontmatter(frontmatter) + convert_body(body),
        encoding="utf-8",
    )


def prune_stale_markdown(directory: Path, expected: set[Path]) -> int:
    """Remove generated `.md` files under `directory` whose sources no longer exist."""
    if not directory.exists():
        return 0
    removed = 0
    for existing in sorted(directory.rglob("*.md")):
        if existing not in expected:
            existing.unlink()
            logger.info("  - pruned stale %s", existing.relative_to(paths.PROJECT_ROOT))
            removed += 1
    return removed
