"""Build a self-contained talk map for the Eleventy build.

Geocoding results are cached in `data/geocache.json` so the build needs no
network access and stays deterministic. Talk locations become markers on an
equirectangular projection over a Natural Earth land outline (`data/world-land.json`).

Run: uv run python -m scripts.build.build_talkmap [--refresh | --check]
"""

from __future__ import annotations

import argparse
import json
import logging
import math
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from collections.abc import Callable
from html import escape
from pathlib import Path
from typing import Any

from scripts.build import paths
from scripts.build.content.frontmatter import split_frontmatter

logger = logging.getLogger(__name__)

ROOT = paths.PROJECT_ROOT
TALKS_SOURCE = paths.TALKS_DIR
CONTENT = paths.BUILD_CONTENT_DIR / "talks"
GEOCACHE = paths.DATA_DIR / "geocache.json"
LAND = paths.DATA_DIR / "world-land.json"
OUT = paths.BUILD_INCLUDES_DIR / "talk-map.njk"
LAND_OUT = paths.BUILD_ASSETS_DIR / "talk-map-land.svg"
SITE_URL = "https://adafede.github.io"

NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
NOMINATIM_USER_AGENT = "adafede.github.io-talkmap/1.0 (+https://adafede.github.io)"

# The land outline is a "paper map" beige under the theme-styled markers, so its
# colours are fixed and it can live outside the page. Baking them here keeps the
# file self-contained; an inline <path> takes them from CSS instead.
LAND_FILL = "#ded8cd"
LAND_STROKE = "#c6bfb1"
LAND_STROKE_WIDTH = 0.5

# Equirectangular. Cropped tightly to Europe: at a wider extent every
# talk sits in one overlapping cluster near the Alps and the labels collide.
WIDTH, HEIGHT = 960, 480
LON_MIN, LON_MAX = -11.0, 24.0
LAT_MIN, LAT_MAX = 35.0, 56.0


def lang_attr(tag: str) -> str:
    """Return a ` lang="…"` attribute for a non-English string, or nothing."""
    return f' lang="{escape(tag)}"' if tag else ""


EVENT_KINDS = ("Talk", "Poster", "Workshop")


def link_context(talk: dict[str, Any]) -> str:
    """Return hidden link text that makes a talk's link name unique.

    ``", poster, 2022-04-22"``: the same title recurs at different events, and
    twice at one, so a link named by its title alone would not say where it
    goes (WCAG 2.4.9, AAA). Mirrors the ``eventLinkContext`` filter.
    """
    parts = [c.lower() for c in talk.get("tags", []) if c in EVENT_KINDS]
    date = str(talk.get("date", ""))[:10]
    if date:
        parts.append(date)
    return "".join(f", {part}" for part in parts)


def city_name(location: str) -> str:
    """The city alone, without the country the heading above it already names."""
    return location.rsplit(",", 1)[0].strip().strip('"')


def project(lon: float, lat: float) -> tuple[float, float]:
    """Project finite WGS84 `(lon, lat)` degrees onto SVG viewport pixels.

    Raises `ValueError` for non-finite coordinates.
    """
    if not (math.isfinite(lon) and math.isfinite(lat)):
        raise ValueError(f"Non-finite coordinates: ({lon!r}, {lat!r})")
    x = (lon - LON_MIN) / (LON_MAX - LON_MIN) * WIDTH
    y = (LAT_MAX - lat) / (LAT_MAX - LAT_MIN) * HEIGHT
    return x, y


def _clip_ring(
    pts: list[tuple[float, float]],
    x_min: float,
    y_min: float,
    x_max: float,
    y_max: float,
) -> list[tuple[float, float]]:
    """Sutherland-Hodgman polygon clip against `[x_min, x_max] x [y_min, y_max]`.

    Degenerate axis-aligned intersections return the first endpoint instead of
    dividing by zero. Raises `ValueError` on non-finite input vertices.
    """
    if any(not (math.isfinite(x) and math.isfinite(y)) for x, y in pts):
        raise ValueError("Polygon ring contains non-finite vertex")

    def clip_edge(
        poly: list[tuple[float, float]],
        inside: Callable[[tuple[float, float]], bool],
        intersect: Callable[
            [tuple[float, float], tuple[float, float]],
            tuple[float, float],
        ],
    ) -> list[tuple[float, float]]:
        if not poly:
            return []
        out: list[tuple[float, float]] = []
        prev = poly[-1]
        prev_in = inside(prev)
        for curr in poly:
            curr_in = inside(curr)
            if curr_in:
                if not prev_in:
                    out.append(intersect(prev, curr))
                out.append(curr)
            elif prev_in:
                out.append(intersect(prev, curr))
            prev, prev_in = curr, curr_in
        return out

    def ix_x(
        bound: float,
        a: tuple[float, float],
        b: tuple[float, float],
    ) -> tuple[float, float]:
        dx = b[0] - a[0]
        return a if dx == 0.0 else (bound, a[1] + (b[1] - a[1]) * (bound - a[0]) / dx)

    def ix_y(
        bound: float,
        a: tuple[float, float],
        b: tuple[float, float],
    ) -> tuple[float, float]:
        dy = b[1] - a[1]
        return a if dy == 0.0 else (a[0] + (b[0] - a[0]) * (bound - a[1]) / dy, bound)

    poly = clip_edge(pts, lambda p: p[0] >= x_min, lambda a, b: ix_x(x_min, a, b))
    poly = clip_edge(poly, lambda p: p[0] <= x_max, lambda a, b: ix_x(x_max, a, b))
    poly = clip_edge(poly, lambda p: p[1] >= y_min, lambda a, b: ix_y(y_min, a, b))
    return clip_edge(poly, lambda p: p[1] <= y_max, lambda a, b: ix_y(y_max, a, b))


def land_paths() -> str:
    """Land outlines as SVG path data, clipped to the map extent."""
    if not LAND.exists():
        return ""
    features = json.loads(LAND.read_text(encoding="utf-8"))["features"]
    paths = []
    for feature in features:
        geometry = feature.get("geometry") or {}
        geom_type = geometry.get("type")
        if geom_type == "Polygon":
            polygons = [geometry["coordinates"]]
        elif geom_type == "MultiPolygon":
            polygons = geometry.get("coordinates", [])
        else:
            continue
        for polygon in polygons:
            for ring in polygon:
                if len(ring) < 3:
                    continue
                points = [project(lon, lat) for lon, lat in ring]
                clipped = _clip_ring(points, -10.0, -10.0, WIDTH + 10.0, HEIGHT + 10.0)
                if len(clipped) < 3:
                    continue
                d = "M" + " ".join(f"{x:.1f},{y:.1f}" for x, y in clipped) + "Z"
                paths.append(d)
    return "".join(paths)


def write_land(d: str) -> None:
    """Write the land outline to its own cached file.

    The outline is one path of a few thousand coordinates; inlined it is parsed
    on every talks page load and re-sent with the document. As a file it is
    downloaded once and cached, and only the markers are left in the page.
    """
    LAND_OUT.parent.mkdir(parents=True, exist_ok=True)
    LAND_OUT.write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" '
        f'viewBox="0 0 {WIDTH} {HEIGHT}" width="{WIDTH}" height="{HEIGHT}">'
        f'<path fill="{LAND_FILL}" stroke="{LAND_STROKE}" '
        f'stroke-width="{LAND_STROKE_WIDTH}" d="{d}"/></svg>\n',
        encoding="utf-8",
    )


def _display_path(path: Path) -> Path:
    return path.relative_to(ROOT) if path.is_relative_to(ROOT) else path


def collect_talk_locations(source_dir: Path | None = None) -> list[str]:
    """Return sorted unique non-empty talk locations from authored `.qmd` files."""
    directory = TALKS_SOURCE if source_dir is None else source_dir
    if not directory.exists():
        return []
    locations: set[str] = set()
    for source in sorted(directory.glob("*.qmd")):
        meta, _ = split_frontmatter(source.read_text(encoding="utf-8"))
        location = str(meta.get("location") or "").strip()
        if location:
            locations.add(location)
    return sorted(locations)


def geocode_location(location: str) -> dict[str, Any]:
    """Query Nominatim for one location string and return `{latitude, longitude, address}`."""
    query = urllib.parse.urlencode({"q": location, "format": "json", "limit": 1})
    req = urllib.request.Request(
        f"{NOMINATIM_URL}?{query}",
        headers={
            "Accept": "application/json",
            "User-Agent": NOMINATIM_USER_AGENT,
        },
    )
    with urllib.request.urlopen(req, timeout=30) as response:
        results = json.load(response)
    if not results:
        raise ValueError(f"No geocoding result for {location!r}")
    hit = results[0]
    lat = float(hit["lat"])
    lon = float(hit["lon"])
    if not (math.isfinite(lat) and math.isfinite(lon)):
        raise ValueError(f"Non-finite coordinates from Nominatim for {location!r}")
    return {
        "latitude": lat,
        "longitude": lon,
        "address": str(hit.get("display_name") or location),
    }


def _load_geocache(path: Path) -> dict[str, Any]:
    """Read a JSON geocache mapping from disk, or return an empty mapping if absent."""
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def _missing_from_cache(
    source_dir: Path | None,
    cache: dict[str, Any],
) -> list[str]:
    return [loc for loc in collect_talk_locations(source_dir) if loc not in cache]


def missing_locations(
    source_dir: Path | None = None,
    geocache_path: Path | None = None,
) -> list[str]:
    """Return talk locations absent from `data/geocache.json`."""
    cache = _load_geocache(GEOCACHE if geocache_path is None else geocache_path)
    return _missing_from_cache(source_dir, cache)


def refresh_geocache(
    source_dir: Path | None = None,
    geocache_path: Path | None = None,
    delay_seconds: float = 1.1,
) -> int:
    """Geocode only locations missing from `data/geocache.json` and save updates."""
    cache_file = GEOCACHE if geocache_path is None else geocache_path
    cache = _load_geocache(cache_file)
    missing = _missing_from_cache(source_dir, cache)
    if not missing:
        return 0

    for idx, location in enumerate(missing):
        if idx > 0 and delay_seconds > 0:
            time.sleep(delay_seconds)
        cache[location] = geocode_location(location)
        logger.info("  + geocoded %s", location)

    cache_file.parent.mkdir(parents=True, exist_ok=True)
    cache_file.write_text(
        json.dumps(cache, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    logger.info("  + %s (%d added)", _display_path(cache_file), len(missing))
    return len(missing)


def _load_geocoded_talks(
    content_dir: Path,
    cache: dict[str, Any],
) -> tuple[dict[str, list[dict[str, Any]]], Counter[str]]:
    """Group built talk records by location and count uncached locations."""
    places: dict[str, list[dict[str, Any]]] = {}
    missing: Counter[str] = Counter()
    for source in sorted(content_dir.glob("*.md")):
        meta, _ = split_frontmatter(source.read_text(encoding="utf-8"))
        location = meta.get("location", "")
        if not location:
            continue
        hit = cache.get(location)
        if not hit:
            missing[location] += 1
            continue
        places.setdefault(location, []).append(
            {
                "title": meta.get("title", source.stem),
                "date": meta.get("date", ""),
                "tags": meta.get("tags") or [],
                "venue": meta.get("venue", ""),
                "titleLang": meta.get("titleLang", ""),
                "venueLang": meta.get("venueLang", ""),
                "url": f"/talks/{source.stem}.html",
                "lat": hit["latitude"],
                "lon": hit["longitude"],
            },
        )
    return places, missing


def aggregate_countries(
    places: dict[str, list[dict[str, Any]]],
) -> list[tuple[str, dict[str, Any]]]:
    """Aggregate city-level talk lists into countries ranked by count desc, name asc."""
    countries: dict[str, dict[str, Any]] = {}
    for location, talks in places.items():
        country = location.rsplit(",", 1)[-1].strip().strip('"') or "Unknown"
        entry = countries.setdefault(
            country,
            {"talks": [], "cities": {}, "coords": {}},
        )
        entry["coords"][location] = (talks[0]["lat"], talks[0]["lon"])
        for talk in talks:
            entry["talks"].append((talk, location))
            entry["cities"][location] = entry["cities"].get(location, 0) + 1
    return sorted(countries.items(), key=lambda kv: (-len(kv[1]["talks"]), kv[0]))


def place_markers(
    ranked: list[tuple[str, dict[str, Any]]],
) -> list[tuple[str, dict[str, Any], float, float, float, float]]:
    """Compute marker centroids, sqrt-area radii, and non-overlapping label Y positions.

    Each city has equal weight in the country centroid; labels are shifted downward
    in rank order using the sum of both label half-widths for horizontal clearance.
    Complexity: O(n^2) over country count n.
    """
    biggest = max((len(entry["talks"]) for _, entry in ranked), default=1)
    discs = []
    for country, entry in ranked:
        coords = list(entry["coords"].values())
        mean_lat = sum(lat for lat, _ in coords) / len(coords)
        mean_lon = sum(lon for _, lon in coords) / len(coords)
        x, y = project(mean_lon, mean_lat)
        radius = 7 + 11 * math.sqrt(len(entry["talks"]) / biggest)
        discs.append((country, entry, x, y, radius))

    labels: list[tuple[float, float, float]] = []
    positioned = []
    for country, entry, x, y, radius in discs:
        half_width = 5.2 * len(f"{country} {len(entry['talks'])}")
        label_y = min(y + radius + 14, HEIGHT - 8.0)
        for step in range(14):
            candidate_y = y + radius + 14 + step * 15
            if candidate_y > HEIGHT - 8.0:
                break
            label_y = candidate_y
            clash_label = any(
                abs(px - x) < half_width + pw + 6 and abs(py - label_y) < 14
                for px, py, pw in labels
            )
            clash_dot = any(
                abs(dx - x) < half_width + dr + 4
                and label_y - 6 < dy + dr
                and label_y + 6 > dy - dr
                for _, _, dx, dy, dr in discs
                if not (abs(dx - x) < 0.5 and abs(dy - y) < 0.5)
            )
            if not (clash_label or clash_dot):
                break
        labels.append((x, label_y, half_width))
        positioned.append((country, entry, x, y, radius, label_y))
    return positioned


def render_markers(
    positioned: list[tuple[str, dict[str, Any], float, float, float, float]],
) -> str:
    """Render SVG-only `<g>` marker elements (no HTML elements inside `<svg>`)."""
    markers = []
    for country, entry, x, y, radius, label_y in positioned:
        cities = ", ".join(
            f"{city_name(c)} ({n})" if n > 1 else city_name(c)
            for c, n in sorted(entry["cities"].items())
        )
        count = len(entry["talks"])
        noun = "talk" if count == 1 else "talks"
        markers.append(
            f'<g class="talk-map__country">'
            f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{radius:.1f}">'
            f"<title>{escape(country)} — {count} {noun}: {escape(cities)}</title>"
            f"</circle>"
            f'<text x="{x:.1f}" y="{label_y:.1f}">{escape(country)}'
            f'<tspan class="talk-map__n"> {count}</tspan></text>'
            f"</g>",
        )
    return "".join(markers)


def render_listing(ranked: list[tuple[str, dict[str, Any]]]) -> str:
    """Render accessible `<details>` RDFa country listings below the map."""
    listing = []
    for country, entry in ranked:
        rows = "".join(
            f'<li typeof="Event" resource="{SITE_URL}{escape(t["url"])}#event">'
            f'<a href="{escape(t["url"])}" property="url"><span property="name"{lang_attr(t["titleLang"])}>{escape(t["title"])}</span>'
            f'<span class="visually-hidden">{escape(link_context(t))}</span></a>'
            f'<span class="talk-map__venue">'
            f'<span property="location" typeof="Place"><span property="name">{escape(city_name(location))}</span></span>'
            f"{(' · <span property="superEvent" typeof="Event"><span property="name"' + lang_attr(t['venueLang']) + '>' + escape(t['venue']) + '</span></span>') if t['venue'] else ''}"
            f"</span></li>"
            for t, location in sorted(
                entry["talks"],
                key=lambda pair: pair[0]["date"],
                reverse=True,
            )
        )
        cities = ", ".join(city_name(c) for c in sorted(entry["cities"]))
        count = len(entry["talks"])
        noun = "talk" if count == 1 else "talks"
        listing.append(
            f'<details class="talk-map__place"><summary>'
            f'<span class="talk-map__country-name">{escape(country)}</span>'
            f'<span class="talk-map__count">{count}'
            f'<span class="visually-hidden"> {noun}:</span></span>'
            f'<span class="talk-map__cities">{escape(cities)}</span>'
            f"</summary><ul>{rows}</ul></details>",
        )
    return "".join(listing)


def main(argv: list[str] | None = None) -> int:
    """Render the build-time SVG talk map, or check/refresh `data/geocache.json`."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--refresh",
        action="store_true",
        help="geocode talk locations missing from data/geocache.json",
    )
    mode.add_argument(
        "--check",
        action="store_true",
        help="fail if any talk location is missing from data/geocache.json",
    )
    args = parser.parse_args([] if argv is None else argv)

    if args.check:
        missing_locs = missing_locations()
        if missing_locs:
            logger.error(
                "  ! %d talk location(s) missing from %s:",
                len(missing_locs),
                _display_path(GEOCACHE),
            )
            for location in missing_locs:
                logger.error("      %s", location)
            logger.error(
                "  Run `bun run refresh:geocache` and stage data/geocache.json.",
            )
            return 1
        logger.info(
            "  geocache: all talk locations present in %s",
            _display_path(GEOCACHE),
        )
        return 0

    if args.refresh:
        try:
            added = refresh_geocache()
        except (
            urllib.error.URLError,
            TimeoutError,
            json.JSONDecodeError,
            KeyError,
            ValueError,
        ) as exc:
            logger.error("  ! geocache refresh failed (%s); cache untouched", exc)
            return 1
        if added == 0:
            logger.info("  geocache: up to date (%s)", _display_path(GEOCACHE))
        if not CONTENT.exists():
            return 0

    if not CONTENT.exists():
        logger.error("  ! no talk content at %s", CONTENT)
        return 1

    places, missing = _load_geocoded_talks(CONTENT, _load_geocache(GEOCACHE))
    if missing:
        logger.warning(
            "  ! %d talk(s) skipped, location not in %s:",
            sum(missing.values()),
            GEOCACHE.name,
        )
        for location, n in missing.most_common():
            logger.warning("      %s x%d", location, n)

    if not places:
        logger.error("  ! no geocoded talks; talk map not written")
        return 1

    ranked = aggregate_countries(places)
    positioned = place_markers(ranked)
    land = land_paths()
    land_markup = ""
    if land:
        write_land(land)
        land_markup = (
            f'\n  <image href="/talk-map-land.svg" x="0" y="0" '
            f'width="{WIDTH}" height="{HEIGHT}"/>'
        )

    total = sum(len(entry["talks"]) for _, entry in ranked)
    html = f"""<div class="talk-map" role="group" aria-labelledby="talk-map-caption">
<svg viewBox="0 0 {WIDTH} {HEIGHT}" aria-hidden="true" focusable="false">{land_markup}
  {render_markers(positioned)}
</svg>
<p class="talk-map__legend" id="talk-map-caption">{len(ranked)} countries, {total} talks. Marker size grows with the number of talks; the circles carry a tooltip with their cities.</p>
{render_listing(ranked)}
</div>
"""
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(html, encoding="utf-8")
    logger.info(
        "  + %s (%d countries, %d talks)",
        _display_path(OUT),
        len(ranked),
        total,
    )
    if land:
        logger.info(
            "  + %s (%d KB outline)",
            _display_path(LAND_OUT),
            len(land) // 1024,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
