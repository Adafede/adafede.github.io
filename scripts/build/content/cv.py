"""CV section partials, bio markdown, and header metadata migration."""

from __future__ import annotations

import html
import json
import logging
import re
from pathlib import Path

from scripts.build import paths
from scripts.build.content.frontmatter import (
    Metadata,
    clean_abstract,
    split_frontmatter,
)
from scripts.build.content.markdown import convert_body

logger = logging.getLogger(__name__)

CV_SECTIONS = [
    ("experience", "Professional Experience"),
    ("education", "Education"),
    ("awards", "Awards"),
    ("sports", "Sports"),
]

CV_HEADING_RE = re.compile(r"^###\s+(?P<title>.+?)(?:\s*\((?P<range>[^)]*)\))?\s*$")
CV_YEAR_RANGE_RE = re.compile(r"(?P<from>\d{4})\s*[-‐‑‒–—―]+\s*(?P<to>present|\d{4})")
_BOLD_RE = re.compile(r"\*\*(.+?)\*\*")
_ITALIC_RE = re.compile(r"(?<!\*)\*([^*]+?)\*(?!\*)")
_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\((https?://[^\s)]+)\)")
_AUTOLINK_RE = re.compile(r"&lt;(https?://(?:(?!&gt;)\S)+)&gt;")
_BULLET_LEAD_RE = re.compile(r"\*\*(.+?)\*\*\s*:?\s*(.*)$", re.DOTALL)
_FILE_YEAR_RE = re.compile(r"_(\d{4})_")
_BIO_HEADING_RE = re.compile(r"^##\s+Bio\s*\n")


def inline_md(text: str) -> str:
    """Convert the inline Markdown used by CV partials into escaped HTML."""
    escaped = html.escape(text, quote=True)
    links: list[str] = []

    def _stash_md_link(match: re.Match[str]) -> str:
        label, url = match.group(1), match.group(2)
        label = _BOLD_RE.sub(r"<strong>\1</strong>", label)
        label = _ITALIC_RE.sub(r"<em>\1</em>", label)
        links.append(f'<a href="{url}">{label}</a>')
        return f"\x00LINK_{len(links) - 1}\x00"

    def _stash_auto_link(match: re.Match[str]) -> str:
        url = match.group(1)
        links.append(f'<a href="{url}">{url}</a>')
        return f"\x00LINK_{len(links) - 1}\x00"

    escaped = _MD_LINK_RE.sub(_stash_md_link, escaped)
    escaped = _AUTOLINK_RE.sub(_stash_auto_link, escaped)
    escaped = _BOLD_RE.sub(r"<strong>\1</strong>", escaped)
    escaped = _ITALIC_RE.sub(r"<em>\1</em>", escaped)

    for idx, anchor in enumerate(links):
        escaped = escaped.replace(f"\x00LINK_{idx}\x00", anchor)
    return escaped.strip()


def clean_cv_bullets(body: str) -> list[Metadata]:
    """Join wrapped bullet lines into one structured entry per bullet."""
    bullets: list[str] = []
    current: list[str] = []

    for line in body.splitlines():
        stripped = line.strip()
        if stripped.startswith("- "):
            if current:
                bullets.append(" ".join(" ".join(current).split()))
            current = [stripped[2:]]
        elif stripped and current:
            current.append(stripped)

    if current:
        bullets.append(" ".join(" ".join(current).split()))

    out = []
    for text in bullets:
        lead = _BULLET_LEAD_RE.match(text)
        if lead:
            out.append(
                {
                    "label": lead.group(1).strip(),
                    "detail": inline_md(lead.group(2).strip()),
                },
            )
        else:
            out.append({"label": None, "detail": inline_md(text)})
    return out


def parse_cv_entry(path: Path) -> Metadata | None:
    """Parse a CV partial `.qmd` file into structured timeline or bullet data."""
    text = path.read_text(encoding="utf-8").strip()
    if not text:
        return None

    match = (
        CV_HEADING_RE.match(text.splitlines()[0]) if text.startswith("###") else None
    )
    if match:
        title = match.group("title").strip()
        date_range = (match.group("range") or "").strip()
        body = text.split("\n", 1)[1].strip() if "\n" in text else ""
        kind = "heading"
    else:
        title = ""
        date_range = ""
        body = text
        kind = "bullets"

    year_match = CV_YEAR_RANGE_RE.match(date_range)
    start = int(year_match.group("from")) if year_match else None
    end = year_match.group("to") if year_match else None

    file_year = _FILE_YEAR_RE.match(path.name)
    if start is None and file_year:
        start = int(file_year.group(1))

    cleaned = clean_abstract(body) if kind == "heading" else None

    return {
        "title": title,
        "summary": inline_md(cleaned) if cleaned else None,
        "bullets": clean_cv_bullets(body) if kind == "bullets" else None,
        "startYear": start,
        "endYear": None if not end or end == "present" else int(end),
        "current": end == "present",
        "order": file_year.group(1) if file_year else "9999",
    }


def migrate_cv() -> int:
    """Migrate CV section partials, bio markdown, and header metadata to JSON."""
    written = 0
    target_dir = paths.BUILD_CONTENT_DIR / "cv"
    target_dir.mkdir(parents=True, exist_ok=True)

    for folder, label in CV_SECTIONS:
        source_dir = paths.CV_DIR / folder
        if not source_dir.exists():
            continue
        entries = [parse_cv_entry(p) for p in sorted(source_dir.glob("*.qmd"))]
        entries = [e for e in entries if e]

        target = target_dir / f"{folder}.json"
        target.write_text(
            json.dumps(
                {"label": label, "entries": entries},
                indent=2,
                ensure_ascii=False,
            )
            + "\n",
            encoding="utf-8",
        )
        logger.info("  + %s", target.relative_to(paths.PROJECT_ROOT))
        written += 1

    bio = paths.CV_DIR / "_bio.qmd"
    if bio.exists():
        target = target_dir / "bio.md"
        _, body = split_frontmatter(bio.read_text(encoding="utf-8"))
        body = _BIO_HEADING_RE.sub("", body.lstrip())
        target.write_text(convert_body(body), encoding="utf-8")
        logger.info("  + %s", target.relative_to(paths.PROJECT_ROOT))
        written += 1

    cv_meta_source = paths.CV_DIR / "cv.qmd"
    if cv_meta_source.exists():
        meta, _ = split_frontmatter(cv_meta_source.read_text(encoding="utf-8"))
        target = target_dir / "meta.json"
        payload = {
            "profession": meta.get("cvprofession"),
            "meta": meta.get("cvmeta") or [],
            "contact": {
                "email": (meta.get("cvcontact") or {}).get("email"),
                "location": (meta.get("cvcontact") or {}).get("location"),
            },
        }
        target.write_text(
            json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        logger.info("  + %s", target.relative_to(paths.PROJECT_ROOT))
        written += 1

    return written
