"""Render the academic CV's publications and talks from Quarto source metadata."""

from __future__ import annotations

import json
import re
import subprocess
import unicodedata
from datetime import date
from pathlib import Path
from typing import Any

import yaml

from scripts.site._frontmatter import normalize_doi, split_frontmatter

Metadata = dict[str, Any]
_BIB_ENTRY_HEAD_RE = re.compile(r"@(\w+)\s*\{\s*([^,\s]+)")
_NON_CITEKEY_BIB_TYPES = frozenset({"string", "preamble", "comment"})
_YAML_CACHE: dict[Path, Metadata] = {}


def _load_yaml_cached(path: Path) -> Metadata:
    resolved = path.resolve()
    if resolved not in _YAML_CACHE:
        loaded = yaml.safe_load(resolved.read_text(encoding="utf-8"))
        _YAML_CACHE[resolved] = loaded if isinstance(loaded, dict) else {}
    return _YAML_CACHE[resolved]


def _normalize_doi(value: Any) -> str:
    return (normalize_doi(value) or "").lower()


def _root() -> Path:
    # Anchored to this file rather than the process CWD, so the script resolves
    # the same project root no matter where it is invoked from.
    candidate = Path(__file__).resolve().parents[2]
    for path in (candidate, *candidate.parents):
        if (path / "_quarto.yml").exists() and (path / "talks").is_dir():
            return path
    raise FileNotFoundError("Could not locate the Quarto project root")


def _frontmatter(path: Path) -> Metadata:
    data, _ = split_frontmatter(path.read_text(encoding="utf-8"))
    return data


def _meta(value: Any) -> Any:
    if isinstance(value, list):
        return [_meta(item) for item in value]
    if not isinstance(value, dict):
        return value
    kind, content = value.get("t"), value.get("c")
    if kind is None:
        return {key: _meta(item) for key, item in value.items()}
    if kind == "MetaString":
        return content if isinstance(content, str) else ""
    if kind == "MetaInlines":
        return _inline(content) if isinstance(content, list) else ""
    if kind == "MetaMap":
        return (
            {key: _meta(item) for key, item in content.items()}
            if isinstance(content, dict)
            else {}
        )
    if kind == "MetaList":
        return [_meta(item) for item in content] if isinstance(content, list) else []
    if kind == "Str":
        return content if isinstance(content, str) else ""
    if kind in ("Space", "SoftBreak", "LineBreak"):
        return " "
    if isinstance(content, (list, dict)):
        return _meta(content)
    return content if content is not None else ""


def _inline(node: Any) -> str:
    if isinstance(node, list):
        return "".join(_inline(item) for item in node).strip()
    if not isinstance(node, dict):
        return ""
    kind, content = node.get("t"), node.get("c")
    if kind == "Str":
        return content if isinstance(content, str) else ""
    if kind in ("Space", "SoftBreak", "LineBreak"):
        return " "
    if kind in ("Emph", "Strong", "SmallCaps", "Strikeout", "Underline"):
        return _inline(content) if isinstance(content, list) else ""
    if kind == "Superscript":
        inner = _inline(content) if isinstance(content, list) else ""
        return f"^{inner}^" if inner else ""
    if kind == "Subscript":
        inner = _inline(content) if isinstance(content, list) else ""
        return f"~{inner}~" if inner else ""
    if kind in ("Quoted", "Span", "Link"):
        if isinstance(content, list) and len(content) > 1:
            inner_list = content[1]
            return _inline(inner_list) if isinstance(inner_list, list) else ""
        return ""
    if kind == "Math":
        if (
            isinstance(content, list)
            and len(content) > 1
            and isinstance(content[1], str)
        ):
            return f"${content[1]}$"
        return ""
    if (
        kind == "Code"
        and isinstance(content, list)
        and len(content) > 1
        and isinstance(content[1], str)
    ):
        return content[1]
    return ""


def _bibliography(root: Path) -> dict[str, Metadata]:
    references: dict[str, Metadata] = {}
    chunks: list[str] = []
    for idx, path in enumerate(sorted((root / "articles").glob("**/references.bib"))):
        raw = path.read_text(encoding="utf-8")
        # Namespace entry keys per file so one Pandoc invocation can parse all
        # bibliographies without dropping entries that reuse a citekey.
        chunks.append(
            _BIB_ENTRY_HEAD_RE.sub(
                lambda match, prefix=idx: (
                    match.group(0)
                    if match.group(1).lower() in _NON_CITEKEY_BIB_TYPES
                    else f"@{match.group(1)}{{f{prefix}_{match.group(2)}"
                ),
                raw,
            ),
        )
    if not chunks:
        return references
    result = subprocess.run(
        ["pandoc", "--from=bibtex", "--to=json"],
        input="\n\n".join(chunks),
        check=True,
        capture_output=True,
        text=True,
    )
    document = json.loads(result.stdout)
    for item in _meta(document["meta"].get("references")) or []:
        doi = _normalize_doi(item.get("doi"))
        if doi:
            references[doi] = item
    return references


def _person_name(person: Metadata) -> str:
    return " ".join(
        part
        for part in (
            person.get("given"),
            person.get("dropping-particle"),
            person.get("family"),
        )
        if part
    )


def _key(name: str) -> str:
    decomposed = unicodedata.normalize("NFKD", name.casefold())
    return "".join(char for char in decomposed if char.isalnum())


def _contribution_names(source: Path, metadata: Metadata, field: str) -> set[str]:
    names = set(metadata.get(field, []) or [])
    for relative in metadata.get("metadata-files", []) or []:
        if not relative:
            continue
        path = source.parent / relative
        if not path.exists():
            continue
        data = _load_yaml_cached(path)
        for author in data.get("author", []) or []:
            if not isinstance(author, dict):
                continue
            name_obj = author.get("name") or {}
            literal = (
                (name_obj.get("literal") or _person_name(name_obj))
                if isinstance(name_obj, dict)
                else ""
            )
            if not literal:
                continue
            if author.get("equal-contributor") and field == "cv-equal-contributors":
                names.add(literal)
            if (
                author.get("correspondence") or author.get("corresponding")
            ) and field == "cv-corresponding-authors":
                names.add(literal)
    return {_key(name) for name in names if name}


def _format_authors(
    authors: list[Metadata],
    equal_contributors: set[str],
    corresponding_authors: set[str],
) -> str:
    if not authors:
        return ""
    names = [_person_name(author) for author in authors]
    final_author = _key(names[-1])
    if len(authors) > 6:
        shown: list[Metadata] = authors[:3] + [{"literal": "et al."}]
        shown += [
            author
            for author in authors[3:]
            if _key(_person_name(author)) in corresponding_authors | {final_author}
        ]
    else:
        shown = authors

    formatted = []
    for author in shown:
        name = author.get("literal") or _person_name(author)
        key = _key(name)
        if key == _key("et al."):
            formatted.append("et al.")
            continue
        if key == _key("Adriano Rutz"):
            name = f"**{name}**"
        markers = []
        if key in equal_contributors:
            markers.append(r"\dagger")
        if key == final_author:
            markers.append(r"\ddagger")
        if key in corresponding_authors:
            markers.append("*")
        formatted.append(name + (f"$^{{{' '.join(markers)}}}$" if markers else ""))
    return ", ".join(formatted)


def publication_list() -> str:
    """Format selected academic-CV publications with contributor role markers."""
    root = _root()
    selected = _frontmatter(root / "cv-academic.qmd").get("academic-publications", [])
    references = _bibliography(root)
    entries: list[str] = []

    for relative in selected:
        source = root / relative
        metadata = _frontmatter(source)
        doi = _normalize_doi(metadata["doi"])
        reference = references[doi]
        authors = _meta(reference["author"])
        if not isinstance(authors, list) or not all(
            isinstance(author, dict) for author in authors
        ):
            raise ValueError(f"Invalid author list in bibliography entry for {doi}")
        equal = _contribution_names(source, metadata, "cv-equal-contributors")
        corresponding = _contribution_names(
            source,
            metadata,
            "cv-corresponding-authors",
        )
        title = _meta(reference["title"])
        journal = _meta(reference.get("container-title", ""))
        year = (
            metadata["date"].year
            if isinstance(metadata["date"], date)
            else str(metadata["date"])[:4]
        )
        escaped_title = str(title).replace("[", r"\[").replace("]", r"\]")
        entries.append(
            f"{_format_authors(authors, equal, corresponding)}. "
            f"[{escaped_title}](https://doi.org/{doi}). "
            f"*{journal}*, {year}.",
        )

    return "\n\n".join(entries)


def talk_list() -> str:
    """Format Talk and Workshop entries in reverse chronological order."""
    root = _root()
    talks = []
    for source in (root / "talks").glob("*.qmd"):
        metadata = _frontmatter(source)
        categories = metadata.get("categories", []) or []
        if not {"Talk", "Workshop"}.intersection(categories):
            continue
        talk_date = metadata.get("date") or ""
        year = talk_date.year if isinstance(talk_date, date) else str(talk_date)[:4]
        talks.append((str(talk_date), metadata, year))

    talks.sort(key=lambda item: (item[0], item[1].get("title", "")), reverse=True)
    return "\n".join(
        f"- **{year}** — {metadata['title']}; *{metadata['venue']}*"
        + (f" ({metadata['location']})" if metadata.get("location") else "")
        + "."
        for _, metadata, year in talks
    )
