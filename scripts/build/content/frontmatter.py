"""Shared YAML frontmatter, normalization, and text cleanup helpers."""

from __future__ import annotations

import re
from typing import Any

import yaml

_YAML_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
_YAML_DUMPER = getattr(yaml, "CSafeDumper", yaml.SafeDumper)

Metadata = dict[str, Any]

FRONTMATTER_RE = re.compile(
    r"\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)",
    re.DOTALL,
)
DOI_PREFIX_RE = re.compile(r"^(?:https?://)?(?:dx\.)?doi\.org/", re.IGNORECASE)
FILENAME_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})[_-](.+)$")
_BOLD_RE = re.compile(r"\*\*([^*]+)\*\*")
_ITALIC_LEFT_RE = re.compile(r"(?<![\w*])\*([^*\s][^*]*?)\*")
_ITALIC_RIGHT_RE = re.compile(r"\*([^*\s][^*]*?)\*(?![\w*])")
_SUP_RE = re.compile(r"\^(\d+(?:\^\d+)*)\^")
_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\((?:[^()\s]|\([^()\s]*\))+\)")
_AUTOLINK_RE = re.compile(r"<((?:https?://|mailto:)[^>\s]+)>")
_WS_RE = re.compile(r"\s+")

# Keys that stay even when empty (`tags` is read unconditionally by templates).
ALWAYS_EMITTED = frozenset({"tags"})


def split_frontmatter(text: str) -> tuple[Metadata, str]:
    """Split leading YAML frontmatter from Markdown body text.

    Uses compiled `LibYAML` (`CSafeLoader`) when available, preserving exact
    `SafeLoader` type resolution semantics at `O(N)` parse time.
    """
    match = FRONTMATTER_RE.match(text)
    if not match:
        return {}, text
    loaded = yaml.load(match.group(1), Loader=_YAML_LOADER)
    return (loaded if isinstance(loaded, dict) else {}), text[match.end() :]


def normalize_doi(value: Any) -> str | None:
    """Return a bare DOI string without resolver URL prefix, or None when empty."""
    if not value:
        return None
    text = str(value).strip().strip("<>")
    text = DOI_PREFIX_RE.sub("", text)
    return text.strip() or None


def normalize_url(value: Any) -> str | None:
    """Strip Quarto angle-bracket wrapping from URLs."""
    if not value:
        return None
    return str(value).strip().strip("<>").strip()


def dump_frontmatter(data: Metadata) -> str:
    """Serialize frontmatter mapping as a delimited YAML header block.

    Uses compiled `LibYAML` (`CSafeDumper`) when available while preserving
    insertion order (`sort_keys=False`), Unicode output, and 100-column width.
    """
    dumped = yaml.dump(
        data,
        Dumper=_YAML_DUMPER,
        sort_keys=False,
        allow_unicode=True,
        width=100,
    )
    return f"---\n{dumped}---\n\n"


def compact(data: Metadata) -> Metadata:
    """Drop keys whose value is None, so optional fields are absent, not null."""
    return {k: v for k, v in data.items() if v is not None}


def prune(out: Metadata) -> Metadata:
    """Drop empty keys so generated frontmatter stays faithful to the source."""
    return {
        key: value
        for key, value in out.items()
        if value not in (None, [], {}, "") or key in ALWAYS_EMITTED
    }


def optional_str(value: Any) -> str | None:
    """Normalize optional string fields, treating explicit null/none as absent."""
    if value is None:
        return None
    text = str(value).strip()
    if not text or text.lower() in {"null", "none", "~"}:
        return None
    return text


def strip_inline_markdown(text: str) -> str:
    """Remove inline Markdown emphasis, superscripts, and links from titles."""
    value = _BOLD_RE.sub(r"\1", text)
    value = _ITALIC_LEFT_RE.sub(r"\1", value)
    value = _ITALIC_RIGHT_RE.sub(r"\1", value)
    value = _SUP_RE.sub(r"\1", value)
    value = _MD_LINK_RE.sub(r"\1", value)
    value = _AUTOLINK_RE.sub(r"\1", value)
    return _WS_RE.sub(" ", value).strip()


def clean_abstract(value: Any) -> str | None:
    """Fold a block-scalar abstract (`>` / `|`) into one paragraph."""
    if not value:
        return None
    return " ".join(str(value).split())


def normalize_license(value: Any) -> Metadata | None:
    """Normalize a license string or mapping to `{name, url}` metadata."""
    if not value:
        return None
    if isinstance(value, str):
        urls = {
            "CC BY": "https://creativecommons.org/licenses/by/4.0/",
            "CC BY-SA": "https://creativecommons.org/licenses/by-sa/4.0/",
            "CC0": "https://creativecommons.org/publicdomain/zero/1.0/",
            "CC BY-NC": "https://creativecommons.org/licenses/by-nc/4.0/",
        }
        return compact({"name": value, "url": urls.get(value)})
    if isinstance(value, dict):
        out = {"name": str(value.get("name", ""))}
        if value.get("url"):
            out["url"] = str(value["url"])
        return out
    return None
