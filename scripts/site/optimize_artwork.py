"""Create compact WebP previews for artwork displayed in article and Varia cards."""

from __future__ import annotations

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
# The second, smaller preview offered in `srcset`: what a 1x screen needs for
# the same box. Without it a desktop downloads 512px to show 176px.
SMALL_SIZE = (256, 256)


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
    if not cwebp or source.suffix.lower() not in {".gif", ".png", ".webp"}:
        return False

    with tempfile.TemporaryDirectory() as directory:
        tmp_dir = Path(directory)
        png = tmp_dir / "artwork.png"
        encoded = tmp_dir / "artwork.webp"
        with Image.open(source) as image:
            ext = source.suffix[1:].upper()
            expected_format = "JPEG" if ext == "JPG" else ext
            if image.format != expected_format:
                return False
            if getattr(image, "n_frames", 1) > 1:
                return False
            if (
                expected_format == "WEBP"
                and image.width <= max_size[0]
                and image.height <= max_size[1]
            ):
                return False
            image.seek(0)
            frame = image.convert("RGBA")
        frame.thumbnail(max_size, Image.Resampling.LANCZOS)
        frame.save(png)
        encode_webp(cwebp, png, encoded)
        if encoded.stat().st_size >= source.stat().st_size:
            return False
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(encoded), str(target))
    return True


if __name__ == "__main__":
    if len(sys.argv) not in {3, 4}:
        raise SystemExit("usage: optimize_artwork.py SOURCE TARGET.webp [MAX_SIDE]")
    side = int(sys.argv[3]) if len(sys.argv) == 4 else MAX_SIZE[0]
    if not optimize_artwork(Path(sys.argv[1]), Path(sys.argv[2]), (side, side)):
        raise SystemExit(2)
