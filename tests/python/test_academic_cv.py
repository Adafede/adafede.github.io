"""Tests for scripts.build.academic_cv."""

from __future__ import annotations

from pathlib import Path

from scripts.build import academic_cv
from scripts.build.academic_cv import publication_list, talk_list
from scripts.build.content import entities


def test_academic_cv_uses_quarto_publication_and_talk_metadata():
    """Smoke test against repository sources."""
    publications = publication_list()
    talks = talk_list().splitlines()

    assert len(talks) == 21
    assert "Development of a Generic Method" in talks[-1]
    assert "**Adriano Rutz**$^{*}$" in publications
    assert "**Adriano Rutz**$^{\\dagger}$" in publications
    assert "Mehdi A. Beniddir$^{\\ddagger *}$" in publications
    assert "Justin J. J. van der Hooft" in publications


def test_academic_cv_handles_fixtures_and_cache_clearing(tmp_path: Path, monkeypatch):
    """Fixture-isolated test verifying equal/corresponding/et al. formatting."""
    content_dir = tmp_path / "content"
    (content_dir).mkdir()
    (content_dir / "_quarto.yml").write_text(
        "project:\n  type: default\n",
        encoding="utf-8",
    )
    (content_dir / "talks").mkdir()
    (content_dir / "cv").mkdir()
    (content_dir / "articles" / "first").mkdir(parents=True)
    authors_dir = content_dir / "entities" / "authors"
    authors_dir.mkdir(parents=True)

    (content_dir / "talks" / "2024-05-01_a.qmd").write_text(
        "---\ntitle: Alpha Talk\ndate: 2024-05-01\nvenue: Conf A\n"
        "location: Zurich\ncategories: [Talk]\n---\n",
        encoding="utf-8",
    )
    (content_dir / "talks" / "2024-01-01_skip.qmd").write_text(
        "---\ntitle: Poster Only\ndate: 2024-01-01\nvenue: Conf B\n"
        "categories: [Poster]\n---\n",
        encoding="utf-8",
    )
    (authors_dir / "co1.yml").write_text(
        "author:\n  - id: Co1\n    name:\n      literal: Jane Doe\n"
        "    correspondence: true\n",
        encoding="utf-8",
    )
    (content_dir / "articles" / "first" / "2024_a.qmd").write_text(
        "---\ndate: 2024-06-01\ndoi: https://doi.org/10.1000/XYZ\n"
        "metadata-files:\n  - ../../entities/authors/co1.yml\n---\n",
        encoding="utf-8",
    )
    (content_dir / "articles" / "references.bib").write_text(
        "@article{k,\n"
        "  author = {Rutz, Adriano and Two, A and Three, B and Four, C and Five, D and Six, E and Doe, Jane},\n"
        "  title = {Study [One]},\n"
        "  journal = {Chem J},\n"
        "  year = {2024},\n"
        "  doi = {10.1000/xyz},\n"
        "}\n",
        encoding="utf-8",
    )
    (content_dir / "cv" / "cv-academic.qmd").write_text(
        "---\nacademic-publications:\n  - articles/first/2024_a.qmd\n---\n",
        encoding="utf-8",
    )

    entities._YAML_CACHE.clear()
    monkeypatch.setattr(academic_cv, "_root", lambda: content_dir)

    talks = talk_list()
    assert talks == "- **2024** — Alpha Talk; *Conf A* (Zurich)."

    pubs = publication_list()
    assert "**Adriano Rutz**" in pubs
    assert "et al." in pubs
    assert r"Jane Doe$^{\ddagger *}$" in pubs
    assert r"[Study \[one\]](https://doi.org/10.1000/xyz)" in pubs
