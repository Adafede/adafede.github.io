"""Schema and integrity tests for entity YAML records."""

from __future__ import annotations

import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
ENTITIES_DIR = ROOT / "_includes" / "entities"
ORCID_RE = re.compile(r"^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$")
QID_RE = re.compile(r"^Q\d+$")
ROR_RE = re.compile(r"^https://ror\.org/0[a-z0-9]{6}\d{2}$")


def _orcid_checksum_valid(orcid: str) -> bool:
    """Validate an ORCID check digit per ISO/IEC 7064 (MOD 11-2)."""
    digits = orcid.replace("-", "")
    if len(digits) != 16:
        return False
    total = 0
    for ch in digits[:-1]:
        if not ch.isdigit():
            return False
        total = (total + int(ch)) * 2
    rem = total % 11
    res = (12 - rem) % 11
    expected = "X" if res == 10 else str(res)
    return digits[-1] == expected


def _load_records(kind: str) -> list[tuple[Path, dict]]:
    records: list[tuple[Path, dict]] = []
    for path in sorted((ENTITIES_DIR / kind).glob("*.yml")):
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
        assert isinstance(data, dict), f"{path.name}: expected YAML mapping"
        for key in ("author", "authors", "affiliation", "affiliations"):
            value = data.get(key)
            if isinstance(value, list):
                for item in value:
                    assert isinstance(item, dict), f"{path.name}: invalid entry"
                    records.append((path, item))
            elif isinstance(value, dict):
                records.append((path, value))
    return records


def test_author_entities_are_valid_and_distinct() -> None:
    """Author records must use valid, unique ORCIDs, valid QIDs, and consistent keys."""
    seen_orcids: dict[str, set[str]] = {}
    records = _load_records("authors")
    assert records

    for path, author in records:
        assert "corresponding" not in author, (
            f"{path.name}: use 'correspondence' rather than 'corresponding'"
        )
        name = author.get("name")
        assert isinstance(name, dict), f"{path.name}: missing name mapping"
        literal = name.get("literal")
        assert isinstance(literal, str) and literal.strip(), (
            f"{path.name}: missing name.literal"
        )
        given = str(name.get("given") or "").strip()
        family = str(name.get("family") or "").strip()
        if given and family:
            assert " " in literal, (
                f"{path.name}: literal {literal!r} missing word separator"
            )

        orcid = author.get("orcid")
        if orcid is not None:
            orcid_str = str(orcid).strip()
            assert ORCID_RE.match(orcid_str), f"{path.name}: bad ORCID {orcid_str!r}"
            assert _orcid_checksum_valid(orcid_str), (
                f"{path.name}: invalid ORCID checksum {orcid_str!r}"
            )
            seen_orcids.setdefault(orcid_str, set()).add(
                str(author.get("id") or literal),
            )

        qid = author.get("qid")
        if qid is not None:
            assert QID_RE.match(str(qid).strip()), f"{path.name}: bad QID {qid!r}"

    duplicates = {
        orcid: sorted(ids) for orcid, ids in seen_orcids.items() if len(ids) > 1
    }
    assert not duplicates, f"ORCIDs shared across distinct authors: {duplicates}"


def test_affiliation_entities_are_valid() -> None:
    """Affiliation records must have valid ROR/QID identifiers and no stray keys."""
    records = _load_records("affiliations")
    assert records

    for path, aff in records:
        assert "number" not in aff, f"{path.name}: unexpected 'number' field"
        assert isinstance(aff.get("name"), str) and aff["name"].strip(), (
            f"{path.name}: missing affiliation name"
        )
        ror = aff.get("ror")
        if ror is not None:
            assert ROR_RE.match(str(ror).strip()), f"{path.name}: bad ROR {ror!r}"
        qid = aff.get("qid")
        if qid is not None:
            assert QID_RE.match(str(qid).strip()), f"{path.name}: bad QID {qid!r}"
