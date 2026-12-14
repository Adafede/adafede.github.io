"""Quarto-to-Eleventy Markdown body conversion and generated-file writers."""

from __future__ import annotations

import logging
import re
from pathlib import Path

from scripts.build.content import paths
from scripts.build.content.frontmatter import Metadata, dump_frontmatter

logger = logging.getLogger(__name__)

CODE_FENCE_RE = re.compile(r"^```\{([a-zA-Z0-9_]+)\}\s*$", re.MULTILINE)
QUARTO_OPTION_RE = re.compile(r"^#\|\s*.*\n?", re.MULTILINE)
REFS_DIV_RE = re.compile(r"\n:{3,}\s*\{#refs\}\s*:{3,}\s*\n")
NUMBERED_HEADING_RE = re.compile(r"^###\s+References\s*$", re.MULTILINE)
PARENT_PATH_RE = re.compile(r"(?<=[(\"'])(?:\.\./)+(?=[a-zA-Z0-9_])")
FENCED_BLOCK_RE = re.compile(
    r"^```[^\n]*\n.*?^```[ \t]*$",
    re.MULTILINE | re.DOTALL,
)
IMAGE_LINK_RE = re.compile(
    r"""(?P<attr>\]\(|src=")(?:\.\./)+(?:static/)?(?P<path>images/[^")\s]+)""",
)
SPAN_ATTRS_RE = re.compile(r"\[(?P<text>[^\[\]]+)\]\{(?P<attrs>[^{}]*)\}", re.DOTALL)
QUARTO_RAW_BLOCK_RE = re.compile(
    r"^```\{=html\}\s*$\n(?P<body>.*?)^```\s*$",
    re.MULTILINE | re.DOTALL,
)
QUARTO_IFRAME_RE = re.compile(r"<iframe\b.*?</iframe>", re.DOTALL | re.IGNORECASE)


def absolutise_images(body: str) -> str:
    """Rewrite relative image links (`../static/images/...` or `../images/...`) to `/images/...`."""
    return IMAGE_LINK_RE.sub(lambda m: f"{m.group('attr')}/{m.group('path')}", body)


def rewrite_paths(body: str, extra_depth: int) -> str:
    """Rebase `../x` references for a file sitting `extra_depth` levels below root."""
    if extra_depth <= 0:
        return body
    return PARENT_PATH_RE.sub("../" * extra_depth, body)


def _attrs_to_html(raw: str) -> str:
    out = []
    for key, value in re.findall(r'([a-zA-Z_:][\w:.-]*)="([^"]*)"', raw):
        out.append(f'{key}="{value}"')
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


def convert_body(body: str, extra_depth: int = 0) -> str:
    """Rewrite Quarto/Pandoc-isms into plain Markdown."""
    body = QUARTO_RAW_BLOCK_RE.sub("", body)

    def _clean_quarto_cell(match: re.Match[str]) -> str:
        lang = CODE_FENCE_RE.sub(r"```\1", match.group(0))
        return QUARTO_OPTION_RE.sub("", lang)

    body = re.sub(
        r"^```\{[a-zA-Z0-9_]+\}[ \t]*\n.*?^```[ \t]*$",
        _clean_quarto_cell,
        body,
        flags=re.MULTILINE | re.DOTALL,
    )

    fences: list[str] = []

    def _stash_fence(match: re.Match[str]) -> str:
        fences.append(match.group(0))
        return f"\x00FENCE_{len(fences) - 1}\x00"

    body = FENCED_BLOCK_RE.sub(_stash_fence, body)
    body = QUARTO_OPTION_RE.sub("", body)
    body = REFS_DIV_RE.sub("\n", body)
    body = NUMBERED_HEADING_RE.sub("## References", body)
    body = convert_span_attributes(body)
    body = QUARTO_IFRAME_RE.sub("", body)
    body = rewrite_paths(body, extra_depth)
    body = absolutise_images(body)
    for idx, fence in enumerate(fences):
        body = body.replace(f"\x00FENCE_{idx}\x00", fence)
    return body.strip() + "\n"


def write(target: Path, frontmatter: Metadata, body: str, extra_depth: int = 0) -> None:
    """Write a generated content file with normalized frontmatter and body."""
    target.write_text(
        dump_frontmatter(frontmatter) + convert_body(body, extra_depth),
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
