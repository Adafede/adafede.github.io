"""Shared YAML frontmatter and DOI normalization helpers for site build scripts."""

from __future__ import annotations

import re
from typing import Any

import yaml

FRONTMATTER_RE = re.compile(
    r"\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)",
    re.DOTALL,
)
DOI_PREFIX_RE = re.compile(r"^(?:https?://)?(?:dx\.)?doi\.org/", re.IGNORECASE)


def split_frontmatter(text: str) -> tuple[dict[str, Any], str]:
    """Split leading YAML frontmatter from Markdown body text."""
    match = FRONTMATTER_RE.match(text)
    if not match:
        return {}, text
    loaded = yaml.safe_load(match.group(1))
    return (loaded if isinstance(loaded, dict) else {}), text[match.end() :]


def normalize_doi(value: Any) -> str | None:
    """Return a bare DOI string without resolver URL prefix, or None when empty."""
    if not value:
        return None
    text = str(value).strip().strip("<>")
    text = DOI_PREFIX_RE.sub("", text)
    return text.strip() or None
