"""
Optimise the post screenshots for the Eleventy build.

The Eleventy build serves these directly, so this emits WebP with intrinsic
dimensions when cwebp is available. Otherwise it keeps the PNG files and still adds
their intrinsic dimensions to prevent layout shifts.

The original screenshots live under `static/images/screenshots/`; WebP copies are
written to `build/assets/images/screenshots/` when conversion is available.

Run: uv run python scripts/build/optimize_images.py
"""

from __future__ import annotations

import html
import logging
import os
import re
import shutil
import struct
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from scripts.build import paths
from scripts.build.content.markdown import transform_outside_fences

logger = logging.getLogger(__name__)

PROJECT_ROOT = paths.PROJECT_ROOT
SOURCE_DIR = paths.STATIC_DIR / "images" / "screenshots"
TARGET_DIR = paths.BUILD_ASSETS_DIR / "images" / "screenshots"
BLOG_DIR = paths.BUILD_CONTENT_DIR / "posts"
MAX_DIMENSION = 1400

IMAGE_RE = re.compile(
    r"!\[(?P<alt>[^\]]*)\]\(/images/screenshots/(?P<name>[^)]+)\.png\)",
)


def dimensions(path: Path) -> str | None:
    """Return the intrinsic dimensions of a PNG from its header."""
    with path.open("rb") as image:
        header = image.read(24)

    if len(header) < 24 or header[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    if header[12:16] != b"IHDR":
        return None
    width, height = struct.unpack(">II", header[16:24])
    return f"{width}x{height}" if width and height else None


def _convert_one_screenshot(
    source: Path,
    converter: str | None,
) -> tuple[str, tuple[str, str | None]]:
    """Validate and optionally encode one PNG screenshot to WebP."""
    stem = source.stem
    size = dimensions(source)
    if not size:
        raise ValueError(f"Invalid PNG image (missing IHDR dimensions): {source}")
    if not converter:
        return stem, ("png", size)
    target = TARGET_DIR / f"{stem}.webp"
    width, height = map(int, size.split("x"))
    longest_edge = max(width, height)
    scale = MAX_DIMENSION / longest_edge if longest_edge > MAX_DIMENSION else 1
    out_w = round(width * scale)
    out_h = round(height * scale)
    resize = ["-resize", str(out_w), str(out_h)] if scale < 1 else []
    subprocess.run(
        [
            converter,
            "-quiet",
            "-q",
            "82",
            "-m",
            "6",
            "-metadata",
            "none",
            *resize,
            str(source),
            "-o",
            str(target),
        ],
        check=True,
    )
    return stem, ("webp", f"{out_w}x{out_h}")


def _convert_screenshots(
    converter: str | None,
) -> dict[str, tuple[str, str | None]]:
    """Convert PNG screenshots to WebP in parallel when `cwebp` is available."""
    sources = sorted(SOURCE_DIR.glob("*.png"))
    if not sources:
        return {}
    if converter and len(sources) > 1:
        max_workers = min(len(sources), os.cpu_count() or 1)
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            results = list(
                pool.map(lambda s: _convert_one_screenshot(s, converter), sources),
            )
    else:
        results = [_convert_one_screenshot(s, converter) for s in sources]
    return dict(results)


def _rewrite_post_images(
    rendered: dict[str, tuple[str, str | None]],
    converter: str | None,
) -> None:
    """Rewrite screenshot Markdown links outside fenced code blocks to sized `<img>` tags."""
    if not BLOG_DIR.exists():
        return

    def _replace(match: re.Match[str]) -> str:
        stem = match.group("name")
        extension, dims = rendered.get(stem, ("png", None))
        src = f"/images/screenshots/{stem}.{extension}"
        alt = match.group("alt")
        if not dims:
            return f"![{alt}]({src})"
        width, height = dims.split("x")
        return (
            f'<img src="{html.escape(src, quote=True)}" alt="{html.escape(alt, quote=True)}" '
            f'width="{width}" height="{height}" loading="lazy" decoding="async">'
        )

    for post in sorted(BLOG_DIR.glob("*.md")):
        text = post.read_text(encoding="utf-8")
        updated = transform_outside_fences(text, lambda s: IMAGE_RE.sub(_replace, s))
        if updated != text:
            post.write_text(updated, encoding="utf-8")
            logger.info(
                "    %s: %s with dimensions",
                post.relative_to(PROJECT_ROOT),
                "optimized to WebP" if converter else "kept as PNG",
            )


def main() -> int:
    """Convert post screenshots to WebP and inject explicit dimensions."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    if not SOURCE_DIR.exists():
        return 0

    converter = shutil.which("cwebp")
    if converter:
        TARGET_DIR.mkdir(parents=True, exist_ok=True)
    else:
        logger.info(
            "  ! cwebp not installed; keeping PNG files with intrinsic dimensions",
        )

    rendered = _convert_screenshots(converter)
    _rewrite_post_images(rendered, converter)

    if converter:
        total = sum(
            (TARGET_DIR / f"{stem}.webp").stat().st_size
            for stem, (ext, _) in rendered.items()
            if ext == "webp"
        )
        original = sum(p.stat().st_size for p in SOURCE_DIR.glob("*.png"))
        logger.info(
            "  + build/assets/images/screenshots/*.webp (%d KB -> %d KB)",
            original // 1024,
            total // 1024,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
