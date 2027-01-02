"""Coverage tests for build pipeline, content migration, and validator modules."""

from __future__ import annotations

import io
import json
import runpy
import shutil
import struct
import sys
import urllib.error
from pathlib import Path
from types import TracebackType
from typing import Self

import pytest
from PIL import Image

from scripts.build import (
    academic_cv,
    build_expertise,
    build_talkmap,
    optimize_artwork,
    optimize_images,
    paths,
)
from scripts.build.content import (
    articles,
    cv,
    entities,
    events,
    frontmatter,
    markdown,
    posts,
    varia,
)
from scripts.checks import rdfa_graph


class _FakeHttpResponse(io.BytesIO):
    """Minimal context-manager HTTP response stub for urllib mocks."""

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc_val: BaseException | None,
        exc_tb: TracebackType | None,
    ) -> None:
        self.close()


def test_build_expertise_refresh_render_and_cli(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cover refresh, wrap/pack edge cases, multi-line SVG, and main modes."""
    payload = {
        "results": {
            "bindings": [
                {
                    "topic": {"value": "http://www.wikidata.org/entity/Q1"},
                    "topicLabel": {"value": "metabolomics"},
                    "score": {"value": "64"},
                },
            ],
        },
    }
    monkeypatch.setattr(
        build_expertise.urllib.request,
        "urlopen",
        lambda _req, timeout=120: _FakeHttpResponse(
            json.dumps(payload).encode("utf-8"),
        ),
    )
    fetched = build_expertise.refresh()
    assert fetched["topics"] == [["Q1", "metabolomics", 64]]

    assert build_expertise.pack_topics([]) == []
    assert build_expertise.wrap("", 10.0) == []

    # Force a missing circle id branch and single/multi-line rendering
    real_pack = build_expertise.pack_topics
    monkeypatch.setattr(
        build_expertise,
        "pack_topics",
        lambda topics: [
            *real_pack(topics),
            build_expertise.Circle(x=0.0, y=0.0, r=5.0, ex="MISSING"),
        ],
    )
    rendered = build_expertise.render(
        {
            "topics": [
                (
                    "Q1",
                    "Supercalifragilistic Analytical Mass Spectrometry Imaging",
                    100,
                ),
                ("Q2", "AI", 50),
            ],
        },
    )
    assert "MISSING" not in rendered
    assert "<tspan" in rendered

    cache = tmp_path / "expertise.json"
    out = tmp_path / "expertise.njk"
    monkeypatch.setattr(build_expertise, "CACHE", cache)
    monkeypatch.setattr(build_expertise, "OUT", out)

    # Missing cache exits 1
    assert build_expertise.main([]) == 1

    # Refresh failure exits 1
    def _fail_open(_req: object, timeout: int = 120) -> None:
        raise urllib.error.URLError("offline")

    monkeypatch.setattr(build_expertise.urllib.request, "urlopen", _fail_open)
    assert build_expertise.main(["--refresh"]) == 1

    # Refresh success writes cache and include
    monkeypatch.setattr(
        build_expertise.urllib.request,
        "urlopen",
        lambda _req, timeout=120: _FakeHttpResponse(
            json.dumps(payload).encode("utf-8"),
        ),
    )
    assert build_expertise.main(["--refresh"]) == 0
    assert cache.exists()
    assert out.exists()

    # Cached build succeeds
    assert build_expertise.main([]) == 0


def test_build_talkmap_helpers_refresh_and_land(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cover lang_attr, city_name, clipping, geocoding, land paths, and CLI errors."""
    assert build_talkmap.lang_attr("fr") == ' lang="fr"'
    assert build_talkmap.lang_attr("") == ""
    assert build_talkmap.city_name("Zurich, Switzerland") == "Zurich"

    # clip_global_rings: short ring, culled ring, surviving ring
    surviving = [(0.0, 40.0), (5.0, 40.0), (5.0, 45.0), (0.0, 45.0)]
    culled = [(-100.0, -50.0), (-90.0, -50.0), (-90.0, -40.0)]
    assert build_talkmap.clip_global_rings([[(0.0, 0.0)], culled, surviving]) >= 3

    # Missing land file & missing talks dir
    monkeypatch.setattr(build_talkmap, "LAND", tmp_path / "missing-land.json")
    assert build_talkmap.land_paths() == ""
    assert build_talkmap.collect_talk_locations(tmp_path / "no-talks") == []

    # Valid land GeoJSON covering Polygon, MultiPolygon, Point (ignored), short ring, culled ring, valid ring
    land_file = tmp_path / "world-land.json"
    land_file.write_text(
        json.dumps(
            {
                "features": [
                    {"geometry": {"type": "Point", "coordinates": [0, 0]}},
                    {
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": [[(0.0, 0.0), (1.0, 1.0)]],
                        },
                    },
                    {
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": [culled],
                        },
                    },
                    {
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": [
                                [(8.0, 46.0), (9.0, 46.0), (9.0, 47.0), (8.0, 47.0)],
                            ],
                        },
                    },
                    {
                        "geometry": {
                            "type": "MultiPolygon",
                            "coordinates": [
                                [[(-15.0, 34.0), (-14.0, 34.0), (-14.0, 34.05)]],
                                [[(1.0, 40.0), (2.0, 40.0), (2.0, 41.0)]],
                                [[(-11.2, 40.0), (-11.0, 40.0), (-11.0, 40.0)]],
                                [[(-11.5, 40.0), (-11.364583334, 40.5), (-11.5, 41.0)]],
                            ],
                        },
                    },
                ],
            },
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(build_talkmap, "LAND", land_file)
    d1 = build_talkmap.land_paths()
    d2 = build_talkmap.land_paths()  # cache hit
    assert d1 == d2
    assert d1.startswith("M")

    # geocode_location: success, empty results, non-finite coords
    monkeypatch.setattr(
        build_talkmap.urllib.request,
        "urlopen",
        lambda _req, timeout=30: _FakeHttpResponse(
            json.dumps(
                [{"lat": "47.37", "lon": "8.54", "display_name": "Zurich"}],
            ).encode("utf-8"),
        ),
    )
    assert build_talkmap.geocode_location("Zurich, Switzerland")["latitude"] == 47.37

    monkeypatch.setattr(
        build_talkmap.urllib.request,
        "urlopen",
        lambda _req, timeout=30: _FakeHttpResponse(b"[]"),
    )
    with pytest.raises(ValueError, match="No geocoding result"):
        build_talkmap.geocode_location("Nowhere")

    monkeypatch.setattr(
        build_talkmap.urllib.request,
        "urlopen",
        lambda _req, timeout=30: _FakeHttpResponse(
            json.dumps([{"lat": "nan", "lon": "8.54"}]).encode("utf-8"),
        ),
    )
    with pytest.raises(ValueError, match="Non-finite coordinates"):
        build_talkmap.geocode_location("Bad")

    # refresh_geocache: up-to-date and multi-location with sleep
    talks_dir = tmp_path / "talks_src"
    talks_dir.mkdir()
    (talks_dir / "2025-01-01_a.qmd").write_text(
        "---\nlocation: A, CH\n---\n",
        encoding="utf-8",
    )
    (talks_dir / "2025-01-02_b.qmd").write_text(
        "---\nlocation: B, CH\n---\n",
        encoding="utf-8",
    )
    geocache = tmp_path / "geocache.json"
    sleeps: list[float] = []
    monkeypatch.setattr(build_talkmap.time, "sleep", sleeps.append)
    monkeypatch.setattr(
        build_talkmap,
        "geocode_location",
        lambda loc: {"latitude": 47.0, "longitude": 8.0, "address": loc},
    )
    assert build_talkmap.refresh_geocache(talks_dir, geocache, delay_seconds=0.1) == 2
    assert sleeps == [0.1]
    assert build_talkmap.refresh_geocache(talks_dir, geocache) == 0

    # main(): refresh failure, up-to-date with missing content, full render with land
    monkeypatch.setattr(build_talkmap, "TALKS_SOURCE", talks_dir)
    monkeypatch.setattr(build_talkmap, "GEOCACHE", geocache)
    monkeypatch.setattr(build_talkmap, "CONTENT", tmp_path / "missing_talks")
    monkeypatch.setattr(build_talkmap, "OUT", tmp_path / "talk-map.njk")
    monkeypatch.setattr(build_talkmap, "LAND_OUT", tmp_path / "talk-map-land.svg")

    assert build_talkmap.main(["--refresh"]) == 0
    assert build_talkmap.main([]) == 1

    monkeypatch.setattr(
        build_talkmap,
        "refresh_geocache",
        lambda: (_ for _ in ()).throw(ValueError("boom")),
    )
    assert build_talkmap.main(["--refresh"]) == 1

    content_dir = tmp_path / "built_talks"
    content_dir.mkdir()
    (content_dir / "2025-01-01_a.md").write_text(
        "---\ntitle: T1\nlocation: A, CH\n---\n",
        encoding="utf-8",
    )
    (content_dir / "2025-01-02_no_loc.md").write_text(
        "---\ntitle: T2\n---\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(build_talkmap, "CONTENT", content_dir)
    assert build_talkmap.main([]) == 0
    assert (tmp_path / "talk-map-land.svg").exists()


def test_optimize_images_and_artwork_full_paths(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cover PNG errors, parallel cwebp encoding, missing dirs, and artwork edge cases."""
    bad_png = tmp_path / "bad.png"
    bad_png.write_bytes(b"not a png")
    assert optimize_images.dimensions(bad_png) is None
    bad_ihdr = tmp_path / "bad_ihdr.png"
    bad_ihdr.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + struct.pack(">I", 13)
        + b"XXXX"
        + struct.pack(">II", 1, 1),
    )
    assert optimize_images.dimensions(bad_ihdr) is None

    # Missing source dir returns 0
    monkeypatch.setattr(optimize_images, "SOURCE_DIR", tmp_path / "absent")
    assert optimize_images.main() == 0

    src_dir = tmp_path / "screenshots"
    tgt_dir = tmp_path / "out_webp"
    blog_dir = tmp_path / "posts"
    src_dir.mkdir()
    tgt_dir.mkdir()
    blog_dir.mkdir()
    monkeypatch.setattr(optimize_images, "SOURCE_DIR", src_dir)
    monkeypatch.setattr(optimize_images, "TARGET_DIR", tgt_dir)
    monkeypatch.setattr(optimize_images, "BLOG_DIR", blog_dir)
    monkeypatch.setattr(optimize_images, "PROJECT_ROOT", tmp_path)

    # Empty source dir returns {}
    assert optimize_images._convert_screenshots(None) == {}

    # Missing BLOG_DIR no-op
    monkeypatch.setattr(optimize_images, "BLOG_DIR", tmp_path / "no_blog")
    optimize_images._rewrite_post_images({}, None)
    monkeypatch.setattr(optimize_images, "BLOG_DIR", blog_dir)

    # Unknown image dims fallback in _rewrite_post_images
    post = blog_dir / "a.md"
    post.write_text("![Alt](/images/screenshots/unknown.png)\n", encoding="utf-8")
    optimize_images._rewrite_post_images({}, None)
    assert "![Alt](/images/screenshots/unknown.png)" in post.read_text(encoding="utf-8")

    # Parallel cwebp with 2 PNG images (one > MAX_DIMENSION to trigger resize)
    assert shutil.which("cwebp") is not None
    Image.new("RGB", (1600, 800), "white").save(src_dir / "big.png")
    Image.new("RGB", (400, 300), "white").save(src_dir / "small.png")
    post.write_text("![Big](/images/screenshots/big.png)\n", encoding="utf-8")
    assert optimize_images.main() == 0
    assert "big.webp" in post.read_text(encoding="utf-8")

    # Invalid PNG raises ValueError
    (src_dir / "broken.png").write_bytes(b"oops")
    with pytest.raises(ValueError, match="Invalid PNG"):
        optimize_images._convert_screenshots(None)

    # optimize_artwork edge cases
    mismatch = tmp_path / "fake.png"
    Image.new("RGB", (10, 10), "white").save(mismatch, "JPEG")
    assert not optimize_artwork.optimize_artwork(mismatch, tmp_path / "m.webp")

    small_webp = tmp_path / "tiny.webp"
    Image.new("RGB", (16, 16), "white").save(small_webp, "WEBP")
    assert not optimize_artwork.optimize_artwork(small_webp, tmp_path / "t2.webp")

    tiny_png = tmp_path / "flat.png"
    Image.new("RGB", (4, 4), "white").save(tiny_png, "PNG")
    # Make encoded WebP larger than the tiny source PNG to test size guard.
    monkeypatch.setattr(
        optimize_artwork,
        "encode_webp",
        lambda _c, _p, target: target.write_bytes(
            b"X" * (tiny_png.stat().st_size + 10),
        ),
    )
    assert not optimize_artwork.optimize_artwork(tiny_png, tmp_path / "f2.webp")

    def _raise_bomb(*_args: object, **_kwargs: object) -> None:
        raise Image.DecompressionBombError("too big")

    monkeypatch.setattr(optimize_artwork.Image, "open", _raise_bomb)
    assert not optimize_artwork.optimize_artwork(tiny_png, tmp_path / "b.webp")


def test_rdfa_graph_parallel_empty_and_main(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cover empty typed RDFa, parallel ProcessPoolExecutor, and main exit codes."""
    # Empty typed page triggers quiet parse error
    bad = tmp_path / "bad.html"
    bad.write_text(
        '<!DOCTYPE html><html><body><div typeof=""></div></body></html>',
        encoding="utf-8",
    )
    rel, probs, _, _ = rdfa_graph._check_single_page((str(tmp_path), "bad.html"))
    assert rel == "bad.html"
    assert probs and "no typed node" in probs[0]

    # Parallel pool branch (>= 16 pages)
    par_dir = tmp_path / "par"
    par_dir.mkdir()
    for i in range(18):
        (par_dir / f"p{i:02d}.html").write_text(
            '<!DOCTYPE html><html lang="en"><head><title>T</title></head>'
            '<body><div vocab="https://schema.org/" typeof="Person"><span property="name">A</span></div></body></html>',
            encoding="utf-8",
        )
    probs_par, count = rdfa_graph._check_site_with_count(par_dir)
    assert count == 18
    assert probs_par == []

    # main() exit 2 when unbuilt
    monkeypatch.setattr(rdfa_graph, "SITE_DIR", tmp_path / "empty_dist")
    assert rdfa_graph.main() == 2

    # main() exit 0 when clean
    (par_dir / "index.html").write_text(
        "<!DOCTYPE html><html><body>ok</body></html>",
        encoding="utf-8",
    )
    monkeypatch.setattr(rdfa_graph, "SITE_DIR", par_dir)
    assert rdfa_graph.main() == 0

    # main() exit 1 when problem exists (also cover same-page WebPage + Event clash)
    (par_dir / "bad.html").write_text(
        "<!DOCTYPE html><html><body>"
        '<div vocab="https://schema.org/" typeof="WebPage Event" resource="https://adafede.github.io/bad.html">'
        '<span property="name">X</span></div>'
        '<div vocab="http://schema.org/" typeof="Person"><span property="name">A</span></div>'
        "</body></html>",
        encoding="utf-8",
    )
    assert rdfa_graph.main() == 1


def test_academic_cv_edge_cases(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cover Pandoc AST conversion helpers and error branches in academic_cv."""
    assert academic_cv._meta("plain") == "plain"
    assert academic_cv._meta({"a": {"t": "MetaString", "c": "v"}}) == {"a": "v"}
    assert (
        academic_cv._meta({"t": "MetaInlines", "c": [{"t": "Str", "c": "hi"}]}) == "hi"
    )
    assert academic_cv._meta(
        {"t": "MetaMap", "c": {"k": {"t": "MetaString", "c": "x"}}},
    ) == {"k": "x"}
    assert academic_cv._meta(
        {"t": "MetaList", "c": [{"t": "MetaString", "c": "x"}]},
    ) == ["x"]
    assert academic_cv._meta({"t": "Str", "c": "s"}) == "s"
    assert academic_cv._meta({"t": "Space"}) == " "
    assert academic_cv._meta({"t": "Custom", "c": [{"t": "Str", "c": "z"}]}) == ["z"]
    assert academic_cv._meta({"t": "Null", "c": None}) == ""

    assert academic_cv._inline("not-a-dict") == ""
    assert academic_cv._inline({"t": "Space"}) == " "
    assert academic_cv._inline({"t": "Emph", "c": [{"t": "Str", "c": "e"}]}) == "e"
    assert (
        academic_cv._inline({"t": "Superscript", "c": [{"t": "Str", "c": "2"}]})
        == "^2^"
    )
    assert (
        academic_cv._inline({"t": "Subscript", "c": [{"t": "Str", "c": "i"}]}) == "~i~"
    )
    assert (
        academic_cv._inline({"t": "Span", "c": [[], [{"t": "Str", "c": "s"}]]}) == "s"
    )
    assert academic_cv._inline({"t": "Span", "c": []}) == ""
    assert (
        academic_cv._inline({"t": "Math", "c": [{"t": "InlineMath"}, "x+1"]}) == "$x+1$"
    )
    assert academic_cv._inline({"t": "Math", "c": []}) == ""
    assert academic_cv._inline({"t": "Code", "c": [[], "fn()"]}) == "fn()"
    assert academic_cv._inline({"t": "Unknown"}) == ""

    # _root error when missing
    monkeypatch.setattr(academic_cv, "CONTENT_DIR", tmp_path / "nope")
    with pytest.raises(FileNotFoundError):
        academic_cv._root()

    # Empty bibliography & non-citekey @comment + missing/non-dict metadata entries
    empty_root = tmp_path / "empty_content"
    (empty_root / "articles").mkdir(parents=True)
    assert academic_cv._bibliography(empty_root) == {}

    (empty_root / "articles" / "references.bib").write_text(
        "@comment{ignored}\n",
        encoding="utf-8",
    )
    assert academic_cv._bibliography(empty_root) == {}

    source = empty_root / "a.qmd"
    source.write_text("", encoding="utf-8")
    (empty_root / "bad_meta.yml").write_text(
        "author:\n  - just_a_string\n  - name: no_dict\n",
        encoding="utf-8",
    )
    eq, corr = academic_cv._contribution_roles(
        source,
        {"metadata-files": ["", "missing.yml", "bad_meta.yml"]},
    )
    assert eq == set()
    assert corr == set()

    assert academic_cv._format_authors([], set(), set()) == ""

    # Invalid author list in publication_list raises ValueError
    (empty_root / "cv").mkdir()
    (empty_root / "articles" / "first").mkdir()
    (empty_root / "talks").mkdir()
    (empty_root / "_quarto.yml").write_text(
        "project:\n  type: default\n",
        encoding="utf-8",
    )
    (empty_root / "articles" / "first" / "a.qmd").write_text(
        "---\ndate: 2024-01-01\ndoi: 10.1000/bad\n---\n",
        encoding="utf-8",
    )
    (empty_root / "cv" / "cv-academic.qmd").write_text(
        "---\nacademic-publications:\n  - articles/first/a.qmd\n---\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(academic_cv, "_root", lambda: empty_root)
    monkeypatch.setattr(
        academic_cv,
        "_bibliography",
        lambda _r: {"10.1000/bad": {"author": "not-a-list", "title": "T"}},
    )
    with pytest.raises(ValueError, match="Invalid author list"):
        academic_cv.publication_list()


def test_content_modules_full_coverage(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cover remaining helpers across content migration modules."""
    # frontmatter.py
    assert frontmatter.split_frontmatter("no frontmatter") == ({}, "no frontmatter")
    assert frontmatter.normalize_doi("   ") is None
    assert frontmatter.normalize_url(None) is None
    assert frontmatter.normalize_url("  ") == ""
    assert frontmatter.optional_str(None) is None
    assert frontmatter.optional_str("  ") is None
    assert frontmatter.optional_str("  Q1  ") == "Q1"
    assert frontmatter.normalize_license(None) is None
    assert frontmatter.normalize_license("CC BY") == {
        "name": "CC BY",
        "url": "https://creativecommons.org/licenses/by/4.0/",
    }
    assert frontmatter.normalize_license(
        {"name": "Custom", "url": "https://example.org"},
    ) == {
        "name": "Custom",
        "url": "https://example.org",
    }
    assert frontmatter.normalize_license(123) is None

    # markdown.py
    assert markdown.convert_span_attributes("[*ital*]{}") == "ital"

    # entities.py
    dup_affs = [
        ("a.yml", {"id": "x", "name": "One"}),
        ("b.yml", {"id": "x", "name": "Two"}),
    ]
    assert entities.duplicate_affiliation_ids(dup_affs) == [
        ("x", ["a.yml", "b.yml"], ["name"]),
    ]
    split_affs = [
        (
            "a.yml",
            {
                "id": "x1",
                "ror": "https://ror.org/012345678",
                "department": "D",
                "group": "G",
            },
        ),
        (
            "b.yml",
            {
                "id": "x2",
                "ror": "https://ror.org/012345678",
                "department": "D",
                "group": "G",
            },
        ),
    ]
    assert entities.split_affiliation_ids(split_affs)
    unres = entities.unresolved_affiliation_refs(
        [("au.yml", {"id": "A", "affiliations": [{"ref": "missing"}]})],
        [],
    )
    assert unres == {"missing": ["au.yml"]}

    ent_dir = tmp_path / "entities"
    (ent_dir / "authors").mkdir(parents=True)
    (ent_dir / "affiliations").mkdir(parents=True)
    (ent_dir / "affiliations" / "a.yml").write_text(
        "affiliations:\n  - id: x\n    ror: https://ror.org/012345678\n    name: One\n",
        encoding="utf-8",
    )
    (ent_dir / "affiliations" / "b.yml").write_text(
        "affiliations:\n  - id: x\n    ror: https://ror.org/012345678\n    name: Two\n",
        encoding="utf-8",
    )
    (ent_dir / "affiliations" / "c.yml").write_text(
        "affiliations:\n  - id: y\n    ror: https://ror.org/012345678\n    name: Two\n",
        encoding="utf-8",
    )
    (ent_dir / "authors" / "u.yml").write_text(
        "author:\n  - id: U\n    affiliations:\n      - ref: missing\n",
        encoding="utf-8",
    )
    entities.collect_entities(ent_dir)
    assert (
        entities.resolve_metadata_files({"metadata-files": ["missing.yml"]}, tmp_path)
        == {}
    )
    meta_file = tmp_path / "m.yml"
    meta_file.write_text("title: T\nauthor:\n  - id: A\n", encoding="utf-8")
    assert (
        entities.resolve_metadata_files({"metadata-files": ["m.yml"]}, tmp_path)[
            "title"
        ]
        == "T"
    )
    assert (
        entities.author_literal({"name": {"given": "Ada", "family": "Lovelace"}})
        == "Ada Lovelace"
    )
    assert entities.normalize_authors(
        {"author": {"id": "A", "correspondence": True, "equal-contributor": True}},
    )[0]["corresponding"]
    assert entities.normalize_authors({"author": ["skip-non-dict"]}) == []

    # articles.py
    art_fm = articles.build_article_frontmatter(
        {"title": "T", "image": "/x.png", "image-alt": "Alt"},
        "first",
        "2024-01-01",
    )
    assert art_fm["image"] == "/x.png"
    assert art_fm["imageAlt"] == "Alt"

    # posts.py (including staged PDF branch)
    staged_pdf = tmp_path / "assets" / "posts" / "2024-01-01_slug.pdf"
    staged_pdf.parent.mkdir(parents=True)
    staged_pdf.write_bytes(b"%PDF")
    monkeypatch.setattr(paths, "BUILD_ASSETS_DIR", tmp_path / "assets")
    post_fm = posts.build_frontmatter(
        {
            "title": "P",
            "affiliations": {"id": "a", "name": "Org"},
            "description": "Desc",
            "license": "CC BY",
            "doi": "10.1000/p",
            "updated": "2024-02-01",
            "image": "/i.png",
            "draft": True,
        },
        "slug",
        "2024-01-01",
        pdf_slug="2024-01-01_slug",
    )
    assert post_fm["draft"] is True
    assert post_fm["affiliations"] == [{"id": "a", "name": "Org"}]
    bad_posts_src = tmp_path / "bad_posts"
    bad_posts_src.mkdir()
    (bad_posts_src / "no_date.qmd").write_text(
        "---\ntitle: Skip\n---\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(paths, "POSTS_DIR", bad_posts_src)
    assert posts.migrate_posts(tmp_path / "out_posts") == 0

    # cv.py
    assert cv.inline_md(
        "See [Doc](https://example.org) and <https://a.org> and **b** *i*",
    )
    assert cv.clean_cv_bullets("- **Role**: line 1\n  line 2\n- plain bullet\n")
    empty_cv = tmp_path / "empty.qmd"
    empty_cv.write_text("", encoding="utf-8")
    assert cv.parse_cv_entry(empty_cv) is None
    bullet_cv = tmp_path / "_2023_b.qmd"
    bullet_cv.write_text("- plain item\n", encoding="utf-8")
    parsed_b = cv.parse_cv_entry(bullet_cv)
    assert parsed_b is not None and parsed_b["startYear"] == 2023

    # events.py & varia.py
    ev_fm = events.build_event_frontmatter(
        {
            "title": "T",
            "author": [{"name": {"literal": "A"}, "affiliations": [{"ref": "aff1"}]}],
            "title-lang": "fr",
            "description": "D",
            "url": "https://example.org",
            "doi": "10.1000/e",
            "image": "/t.png",
        },
        "2024-01-01",
        "Talk",
    )
    assert ev_fm["titleLang"] == "fr"
    assert ev_fm["affiliationIds"] == ["aff1"]

    var_fm = varia.build_card_frontmatter(
        {"title": "V", "description": "D", "image": "/v.png", "image-alt": "Alt"},
    )
    assert var_fm["imageAlt"] == "Alt"

    # Full cv / events / varia migrate paths
    cv_dir = tmp_path / "cv_src"
    (cv_dir / "experience").mkdir(parents=True)
    (cv_dir / "experience" / "_2020_a.qmd").write_text(
        "### Role (2020 -- 2021)\nDesc\n",
        encoding="utf-8",
    )
    (cv_dir / "_bio.qmd").write_text("## Bio\nHello\n", encoding="utf-8")
    (cv_dir / "cv.qmd").write_text(
        "---\ncvprofession: Sci\ncvcontact:\n  email: a@b.c\n---\n",
        encoding="utf-8",
    )
    talks_dir = tmp_path / "talks_m"
    teach_dir = tmp_path / "teach_m"
    varia_dir = tmp_path / "varia_m" / "grp"
    talks_dir.mkdir()
    teach_dir.mkdir()
    varia_dir.mkdir(parents=True)
    (talks_dir / "2024-01-01_t.qmd").write_text(
        "---\ntitle: T\n---\n",
        encoding="utf-8",
    )
    (teach_dir / "2024-01-01_c.qmd").write_text(
        "---\ntitle: C\n---\n",
        encoding="utf-8",
    )
    (varia_dir / "_skip.qmd").write_text("---\ntitle: S\n---\n", encoding="utf-8")
    (varia_dir / "card.qmd").write_text("---\ntitle: V\n---\n", encoding="utf-8")
    build_content = tmp_path / "bc"
    build_content.mkdir()
    monkeypatch.setattr(paths, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(paths, "CV_DIR", cv_dir)
    monkeypatch.setattr(paths, "TALKS_DIR", talks_dir)
    monkeypatch.setattr(paths, "TEACHING_DIR", teach_dir)
    monkeypatch.setattr(paths, "VARIA_DIR", varia_dir.parent)
    monkeypatch.setattr(paths, "BUILD_CONTENT_DIR", build_content)
    assert cv.migrate_cv() == 3
    assert events.migrate_events() == 2
    assert varia.migrate_varia() == 1

    # Also exercise scripts/build/content/articles.py thesis + profiles branches
    art_dir = tmp_path / "art_src"
    for sub in ("first", "shared", "co"):
        (art_dir / sub).mkdir(parents=True)
    (art_dir / "thesis.qmd").write_text(
        "---\ntitle: Thesis\ndate: 2022\n---\n",
        encoding="utf-8",
    )
    (art_dir / "profiles.qmd").write_text(
        "---\nqid: Q1\norcid: 0000-0001-8588-9969\nscholar: x\n---\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(paths, "ARTICLES_DIR", art_dir)
    assert articles.migrate_articles({"x": {"name": "Inst"}}) == 3

    # Also cover duplicate_affiliation_ids/split_affiliation_ids/unresolved_affiliation_refs default args
    monkeypatch.setattr(paths, "ENTITIES_DIR", ent_dir)
    assert entities.duplicate_affiliation_ids()
    assert entities.split_affiliation_ids()
    assert entities.unresolved_affiliation_refs()


def test_cli_main_guards(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Cover `__main__` entrypoints across scripts cleanly."""
    # scripts/build/content/__main__.py
    monkeypatch.setattr("scripts.build.content.migrate", lambda: 0)
    with pytest.raises(SystemExit) as exc:
        runpy.run_module("scripts.build.content", run_name="__main__")
    assert exc.value.code == 0

    # scripts/build/build_expertise.py
    monkeypatch.setattr(sys, "argv", ["build_expertise.py"])
    with pytest.raises(SystemExit) as exc:
        runpy.run_path("scripts/build/build_expertise.py", run_name="__main__")
    assert exc.value.code == 0

    # scripts/build/build_talkmap.py
    monkeypatch.setattr(sys, "argv", ["build_talkmap.py"])
    with pytest.raises(SystemExit) as exc:
        runpy.run_path("scripts/build/build_talkmap.py", run_name="__main__")
    assert exc.value.code in (0, 1)

    # scripts/build/optimize_images.py
    monkeypatch.setattr(sys, "argv", ["optimize_images.py"])
    with pytest.raises(SystemExit) as exc:
        runpy.run_path("scripts/build/optimize_images.py", run_name="__main__")
    assert exc.value.code == 0

    # scripts/build/optimize_artwork.py usage error & single-file exit 2
    monkeypatch.setattr(sys, "argv", ["optimize_artwork.py"])
    with pytest.raises(SystemExit):
        runpy.run_path("scripts/build/optimize_artwork.py", run_name="__main__")
    svg = tmp_path / "a.svg"
    svg.write_text("<svg/>", encoding="utf-8")
    monkeypatch.setattr(
        sys,
        "argv",
        ["optimize_artwork.py", str(svg), str(tmp_path / "a.webp")],
    )
    with pytest.raises(SystemExit) as exc:
        runpy.run_path("scripts/build/optimize_artwork.py", run_name="__main__")
    assert exc.value.code == 2

    # optimize_artwork.py in-process _run_batch & __main__ --batch
    svg_in = tmp_path / "b.svg"
    svg_in.write_text("<svg/>", encoding="utf-8")
    batch_payload = json.dumps(
        [{"source": str(svg_in), "target": str(tmp_path / "b.webp")}],
    )
    monkeypatch.setattr(sys, "stdin", io.StringIO(batch_payload))
    buf = io.StringIO()
    monkeypatch.setattr(sys, "stdout", buf)
    assert optimize_artwork._run_batch() == 0
    assert json.loads(buf.getvalue()) == [2]

    monkeypatch.setattr(sys, "stdin", io.StringIO(batch_payload))
    monkeypatch.setattr(sys, "argv", ["optimize_artwork.py", "--batch"])
    with pytest.raises(SystemExit) as exc:
        runpy.run_path("scripts/build/optimize_artwork.py", run_name="__main__")
    assert exc.value.code == 0

    # scripts/checks/rdfa_graph.py
    monkeypatch.setattr(sys, "argv", ["rdfa_graph.py"])
    with pytest.raises(SystemExit) as exc:
        runpy.run_path("scripts/checks/rdfa_graph.py", run_name="__main__")
    assert exc.value.code in (0, 2)
