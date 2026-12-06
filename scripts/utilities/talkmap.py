"""
Talk map generator using Folium.

Generates an interactive map of talk locations with metadata from QMD files.
"""

from __future__ import annotations

import json
import sys
from html import escape
from pathlib import Path
from time import sleep

import folium
import markdown  # pyright: ignore[reportMissingTypeStubs]
from geopy import Nominatim  # pyright: ignore[reportMissingTypeStubs]
from geopy.exc import GeopyError  # pyright: ignore[reportMissingTypeStubs]
from geopy.location import Location  # pyright: ignore[reportMissingTypeStubs]

# Project root, computed from this file rather than from the working directory.
# Quarto invokes these with the project root as the CWD, so a cwd-relative root
# resolved there by luck; every other directory gave a root that exists but
# points at the wrong tree, and the failure was a missing file or a silently
# skipped page rather than an error.
PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

from scripts.infrastructure import YamlLoader, get_logger

logger = get_logger(__name__)

DEFAULT_TALKS_DIR = "talks"
DEFAULT_CACHE_FILE = "_cache/geocache.json"
DEFAULT_OUTPUT_MAP = "_site/talk_map.html"
DEFAULT_USER_AGENT = "talk_map_folium"
DEFAULT_SLEEP_SECONDS = 1.0


class GeoCache:
    """Manages geocoding cache for talk locations."""

    def __init__(self, cache_path: Path):
        """Initialize geocache.

        Args:
            cache_path: Path to cache JSON file
        """
        self.cache_path: Path = cache_path
        self.cache: dict[str, dict[str, float | str]] = {}
        self._load()

    def _load(self) -> None:
        """Load cache from disk; fail loudly if an existing cache is corrupt."""
        if self.cache_path.exists():
            try:
                with self.cache_path.open("r", encoding="utf-8") as f:
                    loaded = json.load(f)
            except json.JSONDecodeError as exc:
                raise ValueError(
                    f"Corrupt geocache JSON in {self.cache_path}: {exc}",
                ) from exc
            if not isinstance(loaded, dict):
                raise ValueError(
                    f"Geocache in {self.cache_path} must be a JSON object",
                )
            self.cache = loaded
            logger.info(f"Loaded geocache with {len(self.cache)} locations")
        else:
            self.cache = {}
            # Ensure cache directory exists
            self.cache_path.parent.mkdir(parents=True, exist_ok=True)

    def save(self) -> None:
        """Save cache to disk."""
        try:
            with self.cache_path.open("w", encoding="utf-8") as f:
                json.dump(self.cache, f, indent=2, ensure_ascii=False)
                _ = f.write("\n")
            logger.info(f"Saved geocache with {len(self.cache)} locations")
        except OSError:
            logger.error("Failed to save cache")

    def get(self, location: str) -> dict[str, float | str] | None:
        """Get cached geocoding result.

        Args:
            location: Location string

        Returns:
            Cached geocoding data or None
        """
        return self.cache.get(location)

    def set(
        self,
        location: str,
        latitude: float,
        longitude: float,
        address: str,
    ) -> None:
        """Cache geocoding result.

        Args:
            location: Location string
            latitude: Latitude coordinate
            longitude: Longitude coordinate
            address: Full address from geocoder
        """
        self.cache[location] = {
            "latitude": latitude,
            "longitude": longitude,
            "address": address,
        }


def geocode_location(
    location: str,
    geocoder: Nominatim,
    cache: GeoCache,
    sleep_seconds: float = 1.0,
) -> tuple[float, float] | None:
    """Geocode a location string to coordinates.

    Args:
        location: Location string to geocode
        geocoder: Nominatim geocoder instance
        cache: GeoCache instance
        sleep_seconds: Sleep time between API calls

    Returns:
        Tuple of (latitude, longitude) or None if geocoding failed
    """
    # Check cache first
    cached = cache.get(location)
    if cached:
        return (float(cached["latitude"]), float(cached["longitude"]))

    # Geocode with API
    try:
        geo_info = geocoder.geocode(location)
        if not geo_info:
            logger.warning(f"⚠️  Location not found: {location}")
            return None
        if isinstance(geo_info, Location):
            lat, lon = geo_info.latitude, geo_info.longitude
            cache.set(location, lat, lon, geo_info.address)
        else:
            return None

        # Respect rate limits
        sleep(sleep_seconds)

        return (lat, lon)

    except (AttributeError, TypeError, GeopyError) as e:
        # GeopyError is the base of the quota, rate-limit, unavailable and
        # timeout failures, none of which are OSError or ValueError. Without it
        # a single transient Nominatim failure escaped this function, escaped
        # extract_talks_metadata (which only catches OSError/AttributeError/
        # ValueError), aborted the map build — and because cache.save() runs
        # after extract_talks_metadata returns, discarded every location that
        # had just been geocoded.
        logger.error(f"❌ Error geocoding '{location}': {e}")
        return None


def extract_talks_metadata(
    talks_dir: Path,
    yaml_loader: YamlLoader,
    geocoder: Nominatim,
    cache: GeoCache,
    sleep_seconds: float = 1.0,
) -> list[tuple[float, float, dict[str, object]]]:
    """Extract talk metadata with geocoded locations.

    Args:
        talks_dir: Directory containing talk QMD files
        yaml_loader: YamlLoader instance
        geocoder: Nominatim geocoder instance
        cache: GeoCache instance
        sleep_seconds: Sleep time between API calls

    Returns:
        List of tuples: (latitude, longitude, metadata_dict)
    """
    locations_with_meta: list[tuple[float, float, dict[str, object]]] = []

    for qmd_file in talks_dir.glob("*.qmd"):
        try:
            # Load metadata
            meta_raw = yaml_loader.load_from_path(qmd_file)
            if not meta_raw or not isinstance(meta_raw, dict):
                logger.debug(f"No metadata in {qmd_file.name}")
                continue

            meta: dict[str, object] = meta_raw

            location = meta.get("location", "")
            if not isinstance(location, str):
                logger.debug(f"No location in {qmd_file.name}")
                continue

            location_str = location.strip()
            if not location_str:
                logger.debug(f"No location in {qmd_file.name}")
                continue

            # Geocode location
            coords = geocode_location(location_str, geocoder, cache, sleep_seconds)
            if coords:
                lat, lon = coords
                locations_with_meta.append((lat, lon, meta))
                logger.debug(f"Processed {qmd_file.name}: {location}")

        except (OSError, AttributeError, ValueError):
            logger.error(f"Failed to process {qmd_file.name}")
            continue

    return locations_with_meta


def calculate_map_center(
    locations: list[tuple[float, float, dict[str, object]]],
) -> list[float]:
    """Calculate center point for map based on all locations.

    Args:
        locations: List of (lat, lon, metadata) tuples

    Returns:
        [latitude, longitude] for map center
    """
    if not locations:
        return [0, 0]

    avg_lat = sum(lat for lat, _, _ in locations) / len(locations)
    avg_lon = sum(lon for _, lon, _ in locations) / len(locations)
    return [avg_lat, avg_lon]


def create_popup_html(meta: dict[str, object]) -> str:
    """Create HTML popup content from talk metadata.

    Args:
        meta: Talk metadata dictionary

    Returns:
        HTML string for popup
    """
    # Escaped: the popup is HTML, and a title or venue containing "<" or "&"
    # was written into it verbatim. The description below is Markdown, which is
    # the one field here that is meant to render markup.
    title = f"<b>{escape(str(meta.get('title', 'No title')))}</b>"
    venue = f"Venue: {escape(str(meta['venue']))}" if meta.get("venue") else ""
    date = f"Date: {escape(str(meta['date']))}" if meta.get("date") else ""

    # Convert markdown description to HTML
    desc = ""
    description = meta.get("description")
    if isinstance(description, str):
        desc = markdown.markdown(
            description,
            output_format="html",
        ).strip()

    # Combine and clean up
    popup_html = f"{title}<br>{venue}<br>{date}<br><br>{desc}".strip()
    popup_html = "<br>".join(
        [line for line in popup_html.split("<br>") if line.strip()],
    )

    return popup_html


def generate_map(
    locations: list[tuple[float, float, dict[str, object]]],
    output_path: Path,
) -> None:
    """Generate Folium map with talk locations.

    Args:
        locations: List of (lat, lon, metadata) tuples
        output_path: Path to save HTML map
    """
    if not locations:
        logger.warning("No locations to map")
        return

    # Calculate center
    center = calculate_map_center(locations)

    # Create map
    m = folium.Map(location=center, zoom_start=2)

    # Add markers
    for lat, lon, meta in locations:
        popup_html = create_popup_html(meta)
        _ = folium.Marker(
            [lat, lon],
            popup=folium.Popup(popup_html, max_width=300),
        ).add_to(m)

    # Save map
    output_path.parent.mkdir(parents=True, exist_ok=True)
    _ = m.save(str(output_path))
    logger.info(f"Map saved to {output_path}")


def talkmap(
    talks_dir: str = DEFAULT_TALKS_DIR,
    cache_file: str = DEFAULT_CACHE_FILE,
    output_map: str = DEFAULT_OUTPUT_MAP,
    user_agent: str = DEFAULT_USER_AGENT,
    sleep_seconds: float = DEFAULT_SLEEP_SECONDS,
) -> None:
    """Generate interactive map of talk locations.

    Args:
        talks_dir: Directory containing talk QMD files
        cache_file: Path to geocoding cache JSON file
        output_map: Path to output HTML map file
        user_agent: User agent for geocoding API
        sleep_seconds: Sleep time between API calls
    """
    logger.info("Generating talk map")

    # Initialize components
    yaml_loader = YamlLoader()
    raw_cache = Path(cache_file)
    resolved_cache = raw_cache if raw_cache.is_absolute() else PROJECT_ROOT / raw_cache
    cache = GeoCache(resolved_cache)
    geocoder = Nominatim(user_agent=user_agent)

    # Process talks
    talks_path = PROJECT_ROOT / talks_dir
    if not talks_path.exists():
        logger.error(f"Talks directory not found: {talks_path}")
        return

    logger.info(f"Processing talks from {talks_dir}/")
    locations = extract_talks_metadata(
        talks_path,
        yaml_loader,
        geocoder,
        cache,
        sleep_seconds,
    )

    logger.info(f"Found {len(locations)} geolocated talks")

    # Save cache
    cache.save()

    # Generate map
    if locations:
        generate_map(locations, PROJECT_ROOT / output_map)
        logger.info("Talk map generation complete")
    else:
        logger.warning("No locations found - map not generated")


def main() -> None:
    """CLI entry point."""
    talkmap()


if __name__ == "__main__":
    main()
