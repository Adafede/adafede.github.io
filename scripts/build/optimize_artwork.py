"""Create compact WebP previews for artwork displayed in article and Varia cards."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

# The card box is 11rem (176 CSS px) wide, so 512px covers a 2x display with
# room to spare and stays sharp on a 3x phone. 320px was only 1.8x, which reads
# as a soft thumbnail on exactly the devices most likely to be looking at it.
MAX_SIZE = (512, 512)
MAX_SOURCE_BYTES = 16 * 1024 * 1024
MAX_PIXELS = 40_000_000
_EXPECTED_FORMATS: dict[str, str] = {
    ".gif": "GIF",
    ".jpeg": "JPEG",
    ".jpg": "JPEG",
    ".png": "PNG",
    ".webp": "WEBP",
}


def encode_webp(cwebp: str, png: Path, target: Path) -> None:
    """Encode an intermediate PNG into a stripped WebP file."""
    target.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            cwebp,
            "-quiet",
            "-q",
            "88",
            "-m",
            "6",
            "-metadata",
            "none",
            str(png),
            "-o",
            str(target),
        ],
        check=True,
    )


def optimize_artwork(
    source: Path,
    target: Path,
    max_size: tuple[int, int] = MAX_SIZE,
) -> bool:
    """Downsample static raster artwork for a card preview.

    Animated GIFs and vectors return False so the caller serves the original file
    untouched rather than losing animation or vector sharpness. A WebP source is
    accepted so the small `srcset` variant can be made from the large preview.
    """
    cwebp = shutil.which("cwebp")
    expected_format = _EXPECTED_FORMATS.get(source.suffix.lower())
    if not cwebp or expected_format is None:
        return False
    if source.stat().st_size > MAX_SOURCE_BYTES:
        return False

    with tempfile.TemporaryDirectory() as directory:
        tmp_dir = Path(directory)
        png = tmp_dir / "artwork.png"
        encoded = tmp_dir / "artwork.webp"
        try:
            with Image.open(source) as image:
                if image.format != expected_format:
                    return False
                if getattr(image, "n_frames", 1) > 1:
                    return False
                if image.width * image.height > MAX_PIXELS:
                    return False
                if (
                    expected_format == "WEBP"
                    and image.width <= max_size[0]
                    and image.height <= max_size[1]
                ):
                    return False
                image.seek(0)
                frame = image.convert("RGBA")
        except Image.DecompressionBombError:
            return False
        frame.thumbnail(max_size, Image.Resampling.LANCZOS)
        frame.save(png)
        encode_webp(cwebp, png, encoded)
        if encoded.stat().st_size >= source.stat().st_size:
            return False
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(encoded), str(target))
    return True


def _run_batch() -> int:
    """Process a JSON array of `{source, target, max_side?}` jobs from stdin."""
    jobs = json.load(sys.stdin)
    statuses = []
    for job in jobs:
        side = int(job["max_side"]) if job.get("max_side") else MAX_SIZE[0]
        ok = optimize_artwork(Path(job["source"]), Path(job["target"]), (side, side))
        statuses.append(0 if ok else 2)
    sys.stdout.write(json.dumps(statuses) + "\n")
    return 0


if __name__ == "__main__":
    if len(sys.argv) == 2 and sys.argv[1] == "--batch":
        raise SystemExit(_run_batch())
    if len(sys.argv) not in {3, 4}:
        raise SystemExit(
            "usage: optimize_artwork.py SOURCE TARGET.webp [MAX_SIDE] | --batch",
        )
    side = int(sys.argv[3]) if len(sys.argv) == 4 else MAX_SIZE[0]
    if not optimize_artwork(Path(sys.argv[1]), Path(sys.argv[2]), (side, side)):
        raise SystemExit(2)
