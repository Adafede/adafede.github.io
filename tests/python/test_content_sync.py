from scripts.build.content.markdown import convert_span_attributes


def test_convert_span_attributes_keeps_rdfa_on_non_link_span():
    body = '[metabolomics]{about="wd:Q12149006"}'

    assert convert_span_attributes(body) == (
        '<span about="wd:Q12149006">metabolomics</span>'
    )


def test_entity_files_hold_one_record_each():
    """One author or affiliation per file.

    `MITE_authors_1.yml` and `MITE.yml` each held dozens, which is what made the
    id collisions below invisible: a shared id is obvious in a directory of
    single-record files and buried in a bundle.
    """
    import pathlib

    import yaml

    entities = pathlib.Path(__file__).resolve().parents[2] / "content" / "entities"
    for kind, key in (("authors", "author"), ("affiliations", "affiliations")):
        files = sorted((entities / kind).glob("*.yml"))
        assert files, f"no {kind} entity files found"
        for path in files:
            records = yaml.safe_load(path.read_text())[key]
            assert len(records) == 1, f"{path.name} holds {len(records)} records"


def test_known_affiliation_id_collisions():
    """The id conflations that exist, listed rather than resolved.

    Both directions of the same mistake were here: one id claimed by two files,
    which was `iocb` for the Pluskal and Vondrasek groups of one institute, and
    one organisation split across ids, which was `frankfurt`/`frankfurt2` and
    `fsu_jena`/`fsu_jena_b`. Resolving them by hand rather than in the script is
    the point, so the list is empty and a new collision fails this test instead
    of joining it quietly.
    """
    from scripts.build.content.entities import (
        duplicate_affiliation_ids,
        split_affiliation_ids,
    )

    assert duplicate_affiliation_ids() == []
    assert split_affiliation_ids() == {}


def test_entity_machine_names_are_ascii():
    """Filenames, ids and refs are ASCII; prose is not required to be.

    An id, a ref and a filename have to survive a keyboard, a case-sensitive
    filesystem and a shell that does not quote its arguments: `TÜBINGEN.yml`
    and `HellenBertoletiBarbie ri_unicamp_chem.yml` both broke something.

    Display values are left alone, because they are prose. "ETH Zürich" is how
    the institution writes itself, and a transliterated "ETH Zuerich" in an
    address is a different spelling, not a portable one.
    """
    import pathlib

    import yaml

    entities = pathlib.Path(__file__).resolve().parents[2] / "content" / "entities"
    for kind, key in (("authors", "author"), ("affiliations", "affiliations")):
        for path in (entities / kind).glob("*.yml"):
            assert path.name.isascii(), f"{path.name} is not ASCII"
            assert " " not in path.name, f"{path.name} contains a space"
            for entry in yaml.safe_load(path.read_text())[key]:
                assert entry["id"].isascii(), f"{entry['id']} is not ASCII"
                for affiliation in entry.get("affiliations") or []:
                    assert affiliation["ref"].isascii(), (
                        f"{affiliation['ref']} is not ASCII"
                    )


def test_affiliation_ids_name_their_unit():
    """`<institution>_<unit>[_<group>]`, and the file name is the id.

    `imsb` said nothing about which institute of ETH it was; `ethz_imsb_zamboni`
    says all three parts. An affiliation with no department and no group keeps
    the bare institution, which is unambiguous only because nothing else claims
    it, so a bare id that appears next to its siblings would fail here.
    """
    import pathlib

    import yaml

    directory = (
        pathlib.Path(__file__).resolve().parents[2]
        / "content"
        / "entities"
        / "affiliations"
    )
    records = []
    for path in sorted(directory.glob("*.yml")):
        entry = yaml.safe_load(path.read_text())["affiliations"][0]
        assert path.stem == entry["id"], f"{path.name} is not named after {entry['id']}"
        records.append(entry)

    for entry in records:
        unit = entry.get("department") or entry.get("group")
        if not unit:
            continue
        parts = entry["id"].split("_")
        assert len(parts) > 1, (
            f"{entry['id']} has a department or group but names no unit"
        )


def test_author_file_names_carry_their_affiliation():
    """`<AuthorId>_<affiliation id>[_MULTI][_corr|_eq|_deceased].yml`.

    The name is the only place the distinction between `AdrianoRutz_UNIGE.yml`
    and `AdrianoRutz_IMSB.yml` — one person, two papers, two affiliations —
    survives, so it has to name the affiliation as the id writes it.
    """
    import pathlib

    import yaml

    directory = (
        pathlib.Path(__file__).resolve().parents[2] / "content" / "entities" / "authors"
    )
    for path in sorted(directory.glob("*.yml")):
        entry = yaml.safe_load(path.read_text())["author"][0]
        refs = [a["ref"] for a in entry["affiliations"]]
        suffix = "MULTI" if len(refs) > 1 else refs[0]
        for flag, mark in (
            ("correspondence", "_corr"),
            ("corresponding", "_corr"),
            ("equal-contributor", "_eq"),
            ("equalContributor", "_eq"),
            ("deceased", "_deceased"),
        ):
            if entry.get(flag):
                suffix += mark
        assert path.name == f"{entry['id']}_{suffix}.yml", path.name


def test_cv_year_range_reads_the_dashes_the_sources_write():
    """The heading separator is a run of dashes, not a single one.

    Every `cv/` partial spells the range `2015 -- 2016`: a lone `-` is a hyphen
    in Markdown and `--` is what Pandoc's smart extension turns into an en dash.
    The pattern used to accept only one dash at a time, so it matched nothing,
    `endYear` and `current` came back false for every entry, and the CV page
    printed the start year alone — `2015`, with no range at all. It failed
    quietly, because the filename fallback supplies a start year either way.
    """
    from scripts.build.content.cv import CV_YEAR_RANGE_RE

    for separator in ("--", "–", "—", "-"):
        match = CV_YEAR_RANGE_RE.match(f"2015 {separator} 2016")
        assert match is not None, f"{separator!r} did not parse"
        assert match.group("from") == "2015"
        assert match.group("to") == "2016"

    ongoing = CV_YEAR_RANGE_RE.match("2022 -- present")
    assert ongoing is not None, "'-- present' did not parse"
    assert ongoing.group("to") == "present"

    assert CV_YEAR_RANGE_RE.match("Swiss National ORD Prize") is None


def test_cv_entries_carry_both_years_of_their_range():
    """Every ranged CV entry keeps its end year and its `present` flag.

    The regression test above covers the pattern; this one runs it over the real
    partials through `parse_cv_entry`, so a source whose range stops parsing
    fails on the data rather than on the regex.

    Awards are excluded deliberately: `### Swiss National ORD Prize (2023)` is a
    single point year, not a range, and `endYear`/`current` are correctly empty.
    """
    import pathlib
    import re

    from scripts.build.content.cv import CV_HEADING_RE, parse_cv_entry

    cv_dir = pathlib.Path(__file__).resolve().parents[2] / "content" / "cv"
    ranged = []
    for path in sorted(cv_dir.glob("*/*.qmd")):
        heading = path.read_text(encoding="utf-8").lstrip().splitlines()[0]
        match = CV_HEADING_RE.match(heading)
        if not match:
            continue
        date_range = (match.group("range") or "").strip()
        if re.search(r"\d{4}\s*[-‐‑‒–—―]", date_range):
            ranged.append((path, date_range))

    assert ranged, "no ranged CV entries found"

    for path, date_range in ranged:
        # `parse_cv_entry` returns None for an empty file. Every path reaching
        # here has a heading, so None means the file went blank, and that is
        # worth its own message rather than a TypeError three lines down.
        entry = parse_cv_entry(path)
        assert entry is not None, f"{path.name} parsed to nothing"
        assert entry["startYear"] is not None, f"{path.name} lost its start year"
        assert entry["endYear"] is not None or entry["current"], (
            f"{path.name} lost '{date_range}'"
        )


def test_the_bibliography_is_resolved_against_the_project_root(tmp_path, monkeypatch):
    """The bibliography key was gated on a cwd-relative path.

    `Path("posts") / "references.bib"` resolves against whatever directory the
    process was started in, so every post silently lost its bibliography the
    moment the script was invoked from anywhere but the repo root. The build happens to
    run it from the root, which is why it went unnoticed.
    """
    from scripts.build.content.posts import build_frontmatter

    monkeypatch.chdir(tmp_path)
    frontmatter = build_frontmatter({"title": "T"}, "slug", "2026-01-01")

    assert frontmatter["bibliography"] == "../../../content/posts/references.bib"


def test_prune_keeps_tags_but_drops_the_other_empty_values():
    """An entry with no topics is a fact about the entry; every other empty
    value is a field that was never set."""
    from scripts.build.content.frontmatter import prune

    assert prune({"tags": [], "venue": "", "doi": None, "authors": []}) == {"tags": []}


def test_content_pipeline_paths_are_anchored_to_the_project_root():
    """Content pipeline paths must be absolute and anchored to the repo root."""
    from scripts.build.content import paths

    assert paths.PROJECT_ROOT.is_absolute()
    for path in (
        paths.CONTENT_DIR,
        paths.POSTS_DIR,
        paths.ARTICLES_DIR,
        paths.TALKS_DIR,
        paths.TEACHING_DIR,
        paths.VARIA_DIR,
        paths.CV_DIR,
        paths.ENTITIES_DIR,
        paths.STATIC_DIR,
        paths.DATA_DIR,
    ):
        assert path.is_absolute(), path
        assert path.exists(), path
    assert paths.BUILD_CONTENT_DIR.is_absolute()
    assert paths.DIST_DIR.is_absolute()


def test_clean_removes_generated_files_and_writes_none(tmp_path, monkeypatch):
    """`--clean` is documented as "remove generated files and exit".

    Each section only skipped the write when the target already existed, so a
    clean run over a tree that had never been built wrote every file instead of
    removing them.
    """
    from scripts.build.content import migrate, paths

    for name in ("posts", "talks", "teaching", "varia/tools", "articles/first"):
        (tmp_path / "content" / name).mkdir(parents=True)
    for kind in ("authors", "affiliations"):
        (tmp_path / "content" / "entities" / kind).mkdir(parents=True)
    (tmp_path / "content" / "posts" / "2026-01-01_a.qmd").write_text(
        "---\ntitle: A\n---\nx\n",
    )
    (tmp_path / "content" / "talks" / "2026-01-02_b.qmd").write_text(
        "---\ntitle: B\n---\n",
    )
    (tmp_path / "content" / "varia" / "tools" / "c.qmd").write_text(
        "---\ntitle: C\n---\n",
    )
    (tmp_path / "content" / "articles" / "first" / "2026-01-03_d.qmd").write_text(
        "---\ntitle: D\n---\n",
    )

    monkeypatch.setattr(paths, "PROJECT_ROOT", tmp_path)
    for attr, rel in {
        "CONTENT_DIR": "content",
        "POSTS_DIR": "content/posts",
        "TALKS_DIR": "content/talks",
        "TEACHING_DIR": "content/teaching",
        "VARIA_DIR": "content/varia",
        "ARTICLES_DIR": "content/articles",
        "CV_DIR": "content/cv",
        "ENTITIES_DIR": "content/entities",
        "BUILD_DIR": "build",
        "BUILD_CONTENT_DIR": "build/content",
        "BUILD_ASSETS_DIR": "build/assets",
    }.items():
        monkeypatch.setattr(paths, attr, tmp_path / rel)

    migrate(clean=False)
    content = tmp_path / "build" / "content"
    assert sorted(p.name for p in content.rglob("*.md")) == [
        "2026-01-01_a.md",
        "2026-01-02_b.md",
        "2026-01-03_d.md",
        "c.md",
    ]

    migrate(clean=True)
    assert not [p for p in content.rglob("*") if p.is_file()]

    assert migrate(clean=True) == 0
    assert not [p for p in content.rglob("*") if p.is_file()]


def test_convert_body_preserves_code_language_and_non_quarto_fences():
    from scripts.build.content.markdown import convert_body

    source = (
        "Intro\n\n"
        "```{sh}\n#| label: demo\n#| eval: false\necho hi\n```\n\n"
        "```python\n#| literal comment inside python\nx = 1\n```\n"
    )
    rendered = convert_body(source, extra_depth=3)
    assert "```sh\necho hi\n```" in rendered
    assert "#| label: demo" not in rendered
    assert "```python\n#| literal comment inside python\nx = 1\n```" in rendered


def test_migrate_articles_drops_string_null_identifiers(tmp_path, monkeypatch):
    import json

    from scripts.build.content import paths
    from scripts.build.content.articles import migrate_articles

    monkeypatch.setattr(paths, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(paths, "ARTICLES_DIR", tmp_path / "content" / "articles")
    monkeypatch.setattr(paths, "BUILD_CONTENT_DIR", tmp_path / "build" / "content")
    for rel in (
        "content/articles/first",
        "content/articles/shared",
        "content/articles/co",
        "build/content/articles",
    ):
        (tmp_path / rel).mkdir(parents=True)

    written = migrate_articles(
        clean=False,
        affils_all={"x": {"name": "Inst X", "ror": "null", "qid": "~"}},
    )
    assert written == 1
    registry = json.loads((tmp_path / "build/content/affiliations.json").read_text())
    assert registry == [{"id": "x", "name": "Inst X", "ror": None, "qid": None}]


def test_strip_inline_markdown_strips_links_without_catastrophic_backtracking():
    from scripts.build.content.frontmatter import strip_inline_markdown

    assert strip_inline_markdown("[LOTUS](https://example.org)") == "LOTUS"
    assert (
        strip_inline_markdown("[Foo](https://en.wikipedia.org/wiki/Foo_(bar))") == "Foo"
    )
    assert strip_inline_markdown("[Bar](https://example.org/(a)/(b))") == "Bar"

    unclosed = "[x](" + "!" * 1000
    assert strip_inline_markdown(unclosed) == unclosed
    assert strip_inline_markdown("[x](https://a b)") == "[x](https://a b)"


def test_migrate_prunes_stale_markdown_when_source_is_removed(tmp_path, monkeypatch):
    """Deleting a source `.qmd` removes its generated `.md` on the next migrate."""
    from scripts.build.content import migrate, paths

    for name in ("posts", "talks", "teaching", "varia/tools", "articles/first"):
        (tmp_path / "content" / name).mkdir(parents=True)
    for kind in ("authors", "affiliations"):
        (tmp_path / "content" / "entities" / kind).mkdir(parents=True)

    keep_post = tmp_path / "content" / "posts" / "2026-01-01_keep.qmd"
    drop_post = tmp_path / "content" / "posts" / "2026-01-02_drop.qmd"
    keep_post.write_text("---\ntitle: Keep\n---\nx\n", encoding="utf-8")
    drop_post.write_text("---\ntitle: Drop\n---\ny\n", encoding="utf-8")

    drop_article = tmp_path / "content" / "articles" / "first" / "2026-01-03_drop.qmd"
    drop_article.write_text("---\ntitle: Drop Article\n---\n", encoding="utf-8")

    monkeypatch.setattr(paths, "PROJECT_ROOT", tmp_path)
    for attr, rel in {
        "CONTENT_DIR": "content",
        "POSTS_DIR": "content/posts",
        "TALKS_DIR": "content/talks",
        "TEACHING_DIR": "content/teaching",
        "VARIA_DIR": "content/varia",
        "ARTICLES_DIR": "content/articles",
        "CV_DIR": "content/cv",
        "ENTITIES_DIR": "content/entities",
        "BUILD_DIR": "build",
        "BUILD_CONTENT_DIR": "build/content",
        "BUILD_ASSETS_DIR": "build/assets",
    }.items():
        monkeypatch.setattr(paths, attr, tmp_path / rel)

    migrate(clean=False)
    content = tmp_path / "build" / "content"
    assert sorted(p.name for p in content.rglob("*.md")) == [
        "2026-01-01_keep.md",
        "2026-01-02_drop.md",
        "2026-01-03_drop.md",
    ]

    drop_post.unlink()
    drop_article.unlink()
    migrate(clean=False)
    assert sorted(p.name for p in content.rglob("*.md")) == ["2026-01-01_keep.md"]
