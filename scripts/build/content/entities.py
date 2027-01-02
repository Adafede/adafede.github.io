"""Entity YAML loading, validation, and author normalization helpers."""

from __future__ import annotations

import logging
from pathlib import Path

import yaml

from scripts.build import paths
from scripts.build.content.frontmatter import (
    Metadata,
    compact,
    optional_str,
    split_frontmatter,
)

logger = logging.getLogger(__name__)
_YAML_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
_YAML_CACHE: dict[Path, tuple[tuple[int, int], Metadata]] = {}


def load_yaml(path: Path) -> Metadata:
    """Read a YAML file as a dictionary, invalidated on `(mtime_ns, size)` change.

    Uses compiled `LibYAML` (`CSafeLoader`) when available for `O(N)` parsing.
    """
    resolved = path.resolve()
    stat = resolved.stat()
    stamp = (stat.st_mtime_ns, stat.st_size)
    cached = _YAML_CACHE.get(resolved)
    if cached is not None and cached[0] == stamp:
        return cached[1]
    with resolved.open(encoding="utf-8") as fh:
        loaded = yaml.load(fh, Loader=_YAML_LOADER)
        data = loaded if isinstance(loaded, dict) else {}
    _YAML_CACHE[resolved] = (stamp, data)
    return data


def load_qmd(path: Path) -> tuple[Metadata, str]:
    """Read a `.qmd` file and merge referenced `metadata-files` behind its frontmatter."""
    meta, body = split_frontmatter(path.read_text(encoding="utf-8"))
    return {**resolve_metadata_files(meta, path.parent), **meta}, body


def _load_entity_records(
    entity_type: str,
    key: str,
    entities_dir: Path | None = None,
) -> list[tuple[str, Metadata]]:
    """Read `(filename, entry)` pairs for an entity subdirectory."""
    root = paths.ENTITIES_DIR if entities_dir is None else entities_dir
    records: list[tuple[str, Metadata]] = []
    for path in sorted((root / entity_type).glob("*.yml")):
        for entry in load_yaml(path).get(key) or []:
            records.append((path.name, entry))
    return records


def duplicate_affiliation_ids(
    affil_records: list[tuple[str, Metadata]] | None = None,
) -> list[tuple[str, list[str], list[str]]]:
    """Return affiliation ids claimed by more than one file, and differing keys."""
    records = (
        _load_entity_records("affiliations", "affiliations")
        if affil_records is None
        else affil_records
    )
    by_id: dict[str, list[tuple[str, Metadata]]] = {}
    for filename, entry in records:
        if entry.get("id"):
            by_id.setdefault(entry["id"], []).append((filename, entry))

    out = []
    for identifier, entries in sorted(by_id.items()):
        if len(entries) < 2:
            continue
        all_keys = sorted({key for _, entry in entries for key in entry})
        differing = [
            key
            for key in all_keys
            if len({str(entry.get(key)) for _, entry in entries}) > 1
        ]
        out.append((identifier, [name for name, _ in entries], differing))
    return out


def split_affiliation_ids(
    affil_records: list[tuple[str, Metadata]] | None = None,
) -> dict[str, list[str]]:
    """Detect one organisation and unit recorded under multiple affiliation ids."""
    records = (
        _load_entity_records("affiliations", "affiliations")
        if affil_records is None
        else affil_records
    )
    by_ror: dict[str, list[tuple[str, Metadata]]] = {}
    for _, entry in records:
        if entry.get("ror") and entry.get("id"):
            by_ror.setdefault(entry["ror"], []).append((entry["id"], entry))

    out = {}
    for ror, entries in sorted(by_ror.items()):
        units: dict[str, list[str]] = {}
        for identifier, entry in entries:
            department = entry.get("department")
            key = f"{department}|{entry.get('group')}"
            units.setdefault(key, []).append(identifier)
        for key, ids in units.items():
            if len(ids) > 1:
                out[f"{ror} ({key.replace('|', ' / ')})"] = ids
    return out


def unresolved_affiliation_refs(
    author_records: list[tuple[str, Metadata]] | None = None,
    affil_records: list[tuple[str, Metadata]] | None = None,
) -> dict[str, list[str]]:
    """Return `affiliations: - ref:` values that match no affiliation record."""
    affils = (
        _load_entity_records("affiliations", "affiliations")
        if affil_records is None
        else affil_records
    )
    authors = (
        _load_entity_records("authors", "author")
        if author_records is None
        else author_records
    )
    known = {entry["id"] for _, entry in affils if entry.get("id")}
    out: dict[str, list[str]] = {}
    for filename, entry in authors:
        for affiliation in entry.get("affiliations") or []:
            ref = affiliation.get("ref")
            if ref and ref not in known:
                out.setdefault(ref, []).append(filename)
    return dict(sorted(out.items()))


def collect_entities(
    entities_dir: Path | None = None,
) -> tuple[dict[str, Metadata], dict[str, Metadata]]:
    """Merge every author/affiliation entity file into id-keyed maps."""
    author_records = _load_entity_records("authors", "author", entities_dir)
    affil_records = _load_entity_records("affiliations", "affiliations", entities_dir)

    authors: dict[str, Metadata] = {}
    affiliations: dict[str, Metadata] = {}
    for _, entry in author_records:
        if entry.get("id"):
            authors.setdefault(entry["id"], entry)
    for _, entry in affil_records:
        if entry.get("id"):
            affiliations.setdefault(entry["id"], entry)

    for identifier, files, differing in duplicate_affiliation_ids(affil_records):
        logger.warning(
            "\n  ! %s is claimed by %d affiliation files: %s\n"
            "      differing: %s\n"
            "      not merged; one organisation or one organisation and its groups?",
            identifier,
            len(files),
            ", ".join(files),
            ", ".join(differing) or "nothing — the same record twice",
        )

    for ror, ids in split_affiliation_ids(affil_records).items():
        logger.info(
            "\n  ! one organisation, several ids: %s (ror %s)\n"
            "      same institution split by institute or group; kept apart on purpose",
            ", ".join(ids),
            ror,
        )

    for ref, files in unresolved_affiliation_refs(
        author_records,
        affil_records,
    ).items():
        logger.warning(
            "\n  ! affiliation ref %r names no affiliation, used by %d author file(s)\n"
            "      %s%s",
            ref,
            len(files),
            ", ".join(files[:3]),
            "…" if len(files) > 3 else "",
        )

    return authors, affiliations


def resolve_metadata_files(meta: Metadata, base: Path) -> Metadata:
    """Inline Quarto's `metadata-files` keys into the frontmatter mapping."""
    merged: Metadata = {}
    for rel in meta.get("metadata-files") or []:
        path = (base / rel).resolve()
        if not path.exists():
            logger.warning("  ! missing metadata file: %s", rel)
            continue
        for key, value in (load_yaml(path) or {}).items():
            if isinstance(value, list):
                merged.setdefault(key, []).extend(value)
            else:
                merged[key] = value
    return merged


def author_literal(author: Metadata) -> str:
    """Return an author's formatted display name."""
    name = author.get("name") or {}
    if name.get("literal"):
        return str(name["literal"])
    parts = [
        name.get("given", ""),
        name.get("dropping-particle", ""),
        name.get("family", ""),
    ]
    return " ".join(p for p in parts if p).strip() or author.get("id", "Unknown")


def normalize_authors(meta: Metadata) -> list[Metadata]:
    """Normalize author entries and co-author role flags."""
    raw = meta.get("author") or []
    if isinstance(raw, dict):
        raw = [raw]
    out = []
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        item = compact(
            {
                "name": author_literal(entry),
                "orcid": optional_str(entry.get("orcid")),
                "qid": optional_str(entry.get("qid")),
                "affiliationIds": [
                    a["ref"] for a in entry.get("affiliations") or [] if a.get("ref")
                ],
            },
        )
        if entry.get("correspondence"):
            item["corresponding"] = True
        if entry.get("equal-contributor"):
            item["equalContributor"] = True
        out.append(item)
    return out
