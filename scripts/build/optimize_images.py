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
import re
import shutil
import struct
import subprocess
from pathlib import Path

logger = logging.getLogger(__name__)

PROJECT_ROOT = Path(__file__).resolve().parents[2]
SOURCE_DIR = PROJECT_ROOT / "static" / "images" / "screenshots"
TARGET_DIR = PROJECT_ROOT / "build" / "assets" / "images" / "screenshots"
BLOG_DIR = PROJECT_ROOT / "build" / "content" / "posts"
MAX_DIMENSION = 1400

IMAGE_RE = re.compile(
    r"!\[(?P<alt>[^\]]*)\]\(/images/screenshots/(?P<name>[^)]+)\.png\)",
)
FENCED_BLOCK_RE = re.compile(r"^```[^\n]*\n.*?^```[ \t]*$", re.MULTILINE | re.DOTALL)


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

    rendered: dict[str, tuple[str, str | None]] = {}

    for source in sorted(SOURCE_DIR.glob("*.png")):
        stem = source.stem
        size = dimensions(source)
        if not size:
            raise ValueError(f"Invalid PNG image (missing IHDR dimensions): {source}")
        if converter:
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
            rendered[stem] = ("webp", f"{out_w}x{out_h}")
        else:
            rendered[stem] = ("png", size)

    if BLOG_DIR.exists():
        for post in sorted(BLOG_DIR.glob("*.md")):
            text = post.read_text(encoding="utf-8")
            fences: list[str] = []

            def _stash(
                match: re.Match[str],
                bucket: list[str] = fences,
            ) -> str:
                bucket.append(match.group(0))
                return f"\x00FENCE_{len(bucket) - 1}\x00"

            def replace(match: re.Match[str]) -> str:
                stem = match.group("name")
                extension, dims = rendered.get(stem, ("png", None))
                src = f"/images/screenshots/{stem}.{extension}"
                alt = match.group("alt")
                if not dims:
                    return f"![{alt}]({src})"
                width, height = dims.split("x")
                src_attr = html.escape(src, quote=True)
                alt_attr = html.escape(alt, quote=True)
                return (
                    f'<img src="{src_attr}" alt="{alt_attr}" '
                    f'width="{width}" height="{height}" loading="lazy" decoding="async">'
                )

            stashed = FENCED_BLOCK_RE.sub(_stash, text)
            updated = IMAGE_RE.sub(replace, stashed)
            for idx, fence in enumerate(fences):
                updated = updated.replace(f"\x00FENCE_{idx}\x00", fence)
            if updated != text:
                post.write_text(updated, encoding="utf-8")
                logger.info(
                    "    %s: %s with dimensions",
                    post.relative_to(PROJECT_ROOT),
                    "optimized to WebP" if converter else "kept as PNG",
                )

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
