"""Tests for scripts/build/build_talkmap.py."""

from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from scripts.build import build_talkmap


def test_clip_ring_clips_polygon_to_bounds() -> None:
    """Sutherland-Hodgman clips coordinates outside the viewport box."""
    square = [(-20.0, 5.0), (15.0, 5.0), (15.0, 25.0), (-20.0, 25.0)]
    clipped = build_talkmap._clip_ring(square, 0.0, 0.0, 10.0, 20.0)
    assert clipped
    assert all(0.0 <= x <= 10.0 and 0.0 <= y <= 20.0 for x, y in clipped)


def test_project_maps_extent_corners() -> None:
    """Equirectangular projection maps min/max bounds to SVG viewport corners."""
    x0, y0 = build_talkmap.project(build_talkmap.LON_MIN, build_talkmap.LAT_MAX)
    x1, y1 = build_talkmap.project(build_talkmap.LON_MAX, build_talkmap.LAT_MIN)
    assert x0 == 0.0
    assert y0 == 0.0
    assert x1 == float(build_talkmap.WIDTH)
    assert y1 == float(build_talkmap.HEIGHT)


def test_main_emits_event_fragments_singular_counts_and_no_nunjucks_comments(
    tmp_path: Path,
    monkeypatch,
) -> None:
    """Generated talk-map.njk uses #event IRIs, singular '1 talk:', and no raw {#."""
    content_dir = tmp_path / "content" / "talks"
    content_dir.mkdir(parents=True)
    (content_dir / "2025-01-01_A.md").write_text(
        "---\ntitle: Talk A\ndate: 2025-01-01\nvenue: Conf A\n"
        "location: Zurich, Switzerland\n---\n",
        encoding="utf-8",
    )
    (content_dir / "2025-02-01_B.md").write_text(
        "---\ntitle: Talk B\ndate: 2025-02-01\nvenue: Conf B\n"
        "location: Bern, Switzerland\n---\n",
        encoding="utf-8",
    )
    (content_dir / "2025-03-01_C.md").write_text(
        "---\ntitle: Talk C\ndate: 2025-03-01\nvenue: Conf C\n"
        "location: Prague, Czech Republic\n---\n",
        encoding="utf-8",
    )
    geocache = tmp_path / "geocache.json"
    geocache.write_text(
        json.dumps(
            {
                "Zurich, Switzerland": {"latitude": 47.37, "longitude": 8.54},
                "Bern, Switzerland": {"latitude": 46.95, "longitude": 7.45},
                "Prague, Czech Republic": {"latitude": 50.08, "longitude": 14.43},
            },
        ),
        encoding="utf-8",
    )
    land = tmp_path / "world-land.json"
    land.write_text(json.dumps({"features": []}), encoding="utf-8")
    out = tmp_path / "talk-map.njk"
    land_out = tmp_path / "talk-map-land.svg"

    monkeypatch.setattr(build_talkmap, "CONTENT", content_dir)
    monkeypatch.setattr(build_talkmap, "GEOCACHE", geocache)
    monkeypatch.setattr(build_talkmap, "LAND", land)
    monkeypatch.setattr(build_talkmap, "OUT", out)
    monkeypatch.setattr(build_talkmap, "LAND_OUT", land_out)

    assert build_talkmap.main() == 0
    html = out.read_text(encoding="utf-8")
    assert "{#" not in html
    assert "#}" not in html
    assert 'resource="https://adafede.github.io/talks/2025-01-01_A.html#event"' in html
    assert 'resource="https://adafede.github.io/talks/2025-03-01_C.html#event"' in html
    assert '1<span class="visually-hidden"> talk:</span>' in html
    assert '2<span class="visually-hidden"> talks:</span>' in html


def test_main_returns_nonzero_when_no_geocoded_talks(
    tmp_path: Path,
    monkeypatch,
) -> None:
    """Missing geocodes for all talks exits non-zero instead of succeeding silently."""
    content_dir = tmp_path / "content" / "talks"
    content_dir.mkdir(parents=True)
    (content_dir / "2025-01-01_A.md").write_text(
        "---\ntitle: Talk A\nlocation: Nowhere, Moon\n---\n",
        encoding="utf-8",
    )
    geocache = tmp_path / "geocache.json"
    geocache.write_text("{}", encoding="utf-8")
    out = tmp_path / "talk-map.njk"

    monkeypatch.setattr(build_talkmap, "CONTENT", content_dir)
    monkeypatch.setattr(build_talkmap, "GEOCACHE", geocache)
    monkeypatch.setattr(build_talkmap, "OUT", out)

    assert build_talkmap.main() != 0
    assert not out.exists()


def test_link_context_names_kind_and_date_so_same_day_entries_differ() -> None:
    """A talk and a poster with one title on one day get different link names."""
    talk = {"tags": ["Talk", "LOTUS"], "date": "2022-04-22"}
    poster = {"tags": ["Poster"], "date": "2022-04-22"}
    assert build_talkmap.link_context(talk) == ", talk, 2022-04-22"
    assert build_talkmap.link_context(poster) == ", poster, 2022-04-22"
    assert build_talkmap.link_context({}) == ""


def test_check_mode_reports_missing_and_present_locations(
    tmp_path: Path,
    monkeypatch,
) -> None:
    """`--check` fails when a talk location is absent from geocache.json."""
    talks_dir = tmp_path / "content" / "talks"
    talks_dir.mkdir(parents=True)
    (talks_dir / "2025-01-01_A.qmd").write_text(
        "---\ntitle: Talk A\nlocation: Zurich, Switzerland\n---\n",
        encoding="utf-8",
    )
    geocache = tmp_path / "geocache.json"
    geocache.write_text(
        json.dumps({"Zurich, Switzerland": {"latitude": 47.37, "longitude": 8.54}}),
        encoding="utf-8",
    )
    monkeypatch.setattr(build_talkmap, "TALKS_SOURCE", talks_dir)
    monkeypatch.setattr(build_talkmap, "GEOCACHE", geocache)

    assert build_talkmap.main(["--check"]) == 0

    (talks_dir / "2025-02-01_B.qmd").write_text(
        "---\ntitle: Talk B\nlocation: Basel, Switzerland\n---\n",
        encoding="utf-8",
    )
    assert build_talkmap.missing_locations() == ["Basel, Switzerland"]
    assert build_talkmap.main(["--check"]) == 1


def test_refresh_mode_geocodes_only_missing_locations(
    tmp_path: Path,
    monkeypatch,
) -> None:
    """`--refresh` queries only uncached cities and skips rendering if unbuilt."""
    talks_dir = tmp_path / "content" / "talks"
    talks_dir.mkdir(parents=True)
    (talks_dir / "2025-01-01_A.qmd").write_text(
        "---\ntitle: Talk A\nlocation: Zurich, Switzerland\n---\n",
        encoding="utf-8",
    )
    (talks_dir / "2025-02-01_B.qmd").write_text(
        "---\ntitle: Talk B\nlocation: Basel, Switzerland\n---\n",
        encoding="utf-8",
    )
    geocache = tmp_path / "geocache.json"
    geocache.write_text(
        json.dumps({"Zurich, Switzerland": {"latitude": 47.37, "longitude": 8.54}}),
        encoding="utf-8",
    )

    queried: list[str] = []

    def fake_geocode(location: str) -> dict[str, object]:
        queried.append(location)
        return {"latitude": 47.56, "longitude": 7.59, "address": location}

    monkeypatch.setattr(build_talkmap, "TALKS_SOURCE", talks_dir)
    monkeypatch.setattr(build_talkmap, "GEOCACHE", geocache)
    monkeypatch.setattr(build_talkmap, "CONTENT", tmp_path / "missing-build-talks")
    monkeypatch.setattr(build_talkmap, "geocode_location", fake_geocode)

    assert build_talkmap.main(["--refresh"]) == 0
    assert queried == ["Basel, Switzerland"]
    saved = json.loads(geocache.read_text(encoding="utf-8"))
    assert saved["Zurich, Switzerland"] == {"latitude": 47.37, "longitude": 8.54}
    assert saved["Basel, Switzerland"]["latitude"] == 47.56


def test_project_rejects_non_finite_coordinates() -> None:
    """Non-finite lon/lat inputs fail loudly instead of emitting NaN SVG coords."""
    for bad in (math.nan, math.inf, -math.inf):
        with pytest.raises(ValueError, match="Non-finite coordinates"):
            build_talkmap.project(bad, 47.0)
        with pytest.raises(ValueError, match="Non-finite coordinates"):
            build_talkmap.project(8.0, bad)


def test_clip_ring_handles_degenerate_edges_and_rejects_non_finite() -> None:
    """Axis-aligned boundary segments never divide by zero; NaN vertices raise."""
    collinear = [(0.0, 0.0), (0.0, 10.0), (5.0, 10.0), (5.0, 0.0)]
    clipped = build_talkmap._clip_ring(collinear, 0.0, 0.0, 5.0, 10.0)
    assert len(clipped) == 4
    with pytest.raises(ValueError, match="non-finite vertex"):
        build_talkmap._clip_ring([(math.nan, 0.0), (1.0, 0.0), (1.0, 1.0)], 0, 0, 2, 2)


def test_aggregate_countries_and_place_markers_are_pure_and_ranked() -> None:
    """Aggregation and layout kernels run without global state or monkeypatching."""
    places = {
        "Bern, Switzerland": [
            {"title": "T1", "date": "2024-01-01", "lat": 46.95, "lon": 7.45},
        ],
        "Zurich, Switzerland": [
            {"title": "T2", "date": "2025-01-01", "lat": 47.37, "lon": 8.54},
        ],
        "Paris, France": [
            {"title": "T3", "date": "2023-01-01", "lat": 48.85, "lon": 2.35},
        ],
    }
    ranked = build_talkmap.aggregate_countries(places)
    assert [country for country, _ in ranked] == ["Switzerland", "France"]
    positioned = build_talkmap.place_markers(ranked)
    assert len(positioned) == 2
    assert positioned[0][4] > positioned[1][4]
