from __future__ import annotations

import shutil
from pathlib import Path

import pytest
from PIL import Image

from scripts.build import optimize_artwork as optimize_artwork_mod
from scripts.build.optimize_artwork import optimize_artwork


def test_downsamples_single_frame_gif_to_webp(tmp_path):
    assert shutil.which("cwebp") is not None, "cwebp executable is required"

    source = tmp_path / "artwork.gif"
    target = tmp_path / "artwork.webp"
    Image.new("RGB", (1200, 600), "white").save(source)

    assert optimize_artwork(source, target)
    with Image.open(target) as image:
        assert image.format == "WEBP"
        assert image.size == (512, 256)


def test_downsamples_jpeg_to_webp(tmp_path: Path) -> None:
    """Downsample a large JPEG source into a 512px-wide WebP preview."""
    assert shutil.which("cwebp") is not None, "cwebp executable is required"

    source = tmp_path / "artwork.jpg"
    target = tmp_path / "artwork.webp"
    Image.effect_noise((1200, 600), 64).convert("RGB").save(source, "JPEG", quality=95)

    assert optimize_artwork(source, target)
    with Image.open(target) as image:
        assert image.format == "WEBP"
        assert image.size == (512, 256)


def test_skips_oversized_pixel_artwork(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Skip artwork whose pixel count exceeds `MAX_PIXELS`."""
    monkeypatch.setattr(shutil, "which", lambda _: "cwebp")
    monkeypatch.setattr(optimize_artwork_mod, "MAX_PIXELS", 100)
    source = tmp_path / "huge.jpg"
    target = tmp_path / "huge.webp"
    Image.new("RGB", (20, 20), "white").save(source, "JPEG")

    assert not optimize_artwork(source, target)
    assert not target.exists()


def test_skips_oversized_byte_artwork(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Skip artwork whose file size exceeds `MAX_SOURCE_BYTES`."""
    monkeypatch.setattr(shutil, "which", lambda _: "cwebp")
    monkeypatch.setattr(optimize_artwork_mod, "MAX_SOURCE_BYTES", 10)
    source = tmp_path / "huge-bytes.jpg"
    target = tmp_path / "huge-bytes.webp"
    Image.new("RGB", (20, 20), "white").save(source, "JPEG")

    assert not optimize_artwork(source, target)
    assert not target.exists()


def test_keeps_animated_gif_unchanged(tmp_path, monkeypatch):
    monkeypatch.setattr(shutil, "which", lambda _: "cwebp")
    source = tmp_path / "animation.gif"
    target = tmp_path / "animation.webp"
    first = Image.new("RGB", (8, 8), "white")
    second = Image.new("RGB", (8, 8), "black")
    first.save(source, save_all=True, append_images=[second], duration=100, loop=0)

    assert not optimize_artwork(source, target)
    assert not target.exists()


def test_refuses_to_rasterize_a_vector(tmp_path, monkeypatch):
    """The whole point: an SVG goes out as an SVG, at any size."""
    monkeypatch.setattr(shutil, "which", lambda _: "cwebp")
    source = tmp_path / "logo.svg"
    target = tmp_path / "logo.webp"
    source.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900">'
        '<rect width="1600" height="900" fill="teal"/></svg>',
    )

    assert not optimize_artwork(source, target)
    assert not target.exists()


def test_small_preview_is_made_from_the_webp_preview_at_the_smaller_size(tmp_path):
    """The `srcset` sibling: a 1x screen gets 256px for the same box."""
    assert shutil.which("cwebp") is not None, "cwebp executable is required"

    source = tmp_path / "preview.webp"
    target = tmp_path / "preview-256.webp"
    # Noise, not a flat colour: a flat image is already so small that the
    # resized copy is not smaller, and the optimiser rightly declines.
    Image.effect_noise((512, 256), 64).convert("RGB").save(
        source,
        "WEBP",
        lossless=True,
    )

    assert optimize_artwork(source, target, (256, 256))
    with Image.open(target) as image:
        assert image.size == (256, 128)


def test_batch_mode_processes_multiple_jobs_in_one_invocation(tmp_path):
    """`--batch` returns per-job exit codes `[0, 2]` in a single Python process."""
    import json
    import subprocess
    import sys

    assert shutil.which("cwebp") is not None, "cwebp executable is required"

    gif = tmp_path / "one.gif"
    out_webp = tmp_path / "one.webp"
    Image.new("RGB", (1200, 600), "white").save(gif)

    svg = tmp_path / "logo.svg"
    svg_out = tmp_path / "logo.webp"
    svg.write_text('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')

    payload = json.dumps(
        [
            {"source": str(gif), "target": str(out_webp)},
            {"source": str(svg), "target": str(svg_out)},
        ],
    )
    proc = subprocess.run(
        [sys.executable, "scripts/build/optimize_artwork.py", "--batch"],
        input=payload,
        text=True,
        capture_output=True,
        check=True,
    )
    assert json.loads(proc.stdout) == [0, 2]
    assert out_webp.exists()
    assert not svg_out.exists()
