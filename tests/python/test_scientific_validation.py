"""Scientific validation suite: convergence order, invariants, and stress tests."""

from __future__ import annotations

import math
import random
from pathlib import Path
from typing import Self

import matplotlib.colors as mcolors
import pytest
from cmcrameri import cm

from scripts.build import build_expertise, build_talkmap
from scripts.build.domain import (
    Doi,
    LinearRgbColor,
    OrcidId,
    RorId,
    ScreenBox,
    SrgbUnitColor,
    ViewportExtent,
    Wgs84Coord,
    WikidataQid,
)
from scripts.build.kernels import (
    PolygonClipArena,
    _load_batlowk_via_matplotlib,
    cie_relative_luminance,
    load_batlowk_lut,
    orcid_check_digit,
    project_point,
    rgba_to_hex,
    sample_listed_lut,
    solve_marker_labels_soa,
    srgb_channel_to_linear,
    validate_and_cull_wgs84_ring,
    verify_orcid_checksum,
    wcag_contrast_ratio,
)


def _shoelace_area(pts: list[tuple[float, float]]) -> float:
    """Compute signed area magnitude of a 2D polygon via the Shoelace formula."""
    n = len(pts)
    if n < 3:
        return 0.0
    total = 0.0
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        total += x0 * y1 - x1 * y0
    return 0.5 * abs(total)


def test_clip_polygon_circular_segment_second_order_convergence() -> None:
    """Clipping a regular M-gon disk converges at exact order p = 2.0.

    Analytical circular segment area for radius R and cut x >= d is:
    A = R^2 arccos(d / R) - d sqrt(R^2 - d^2).
    """
    radius = 10.0
    cut_x = 3.0
    exact_area = radius * radius * math.acos(cut_x / radius) - cut_x * math.sqrt(
        radius * radius - cut_x * cut_x,
    )
    arena = PolygonClipArena()
    errors: list[float] = []
    for m in (32, 64, 128, 256, 512):
        poly = [
            (
                radius * math.cos(2.0 * math.pi * i / m),
                radius * math.sin(2.0 * math.pi * i / m),
            )
            for i in range(m)
        ]
        clipped = arena.clip_points(poly, cut_x, -20.0, 20.0, 20.0)
        area = _shoelace_area(clipped)
        errors.append(abs(area - exact_area))

    # Each refinement doubling should reduce error by ~4x (order ~2.0).
    for i in range(len(errors) - 1):
        order = math.log2(errors[i] / errors[i + 1])
        assert 1.9 <= order <= 2.1, f"unexpected convergence order: {order}"


def test_clip_idempotence_containment_and_cull_equivalence() -> None:
    """Sutherland-Hodgman clipping is idempotent and matches pre-image AABB culling."""
    rng = random.Random(7)
    vp = ViewportExtent(
        lon_min=build_talkmap.LON_MIN,
        lon_max=build_talkmap.LON_MAX,
        lat_min=build_talkmap.LAT_MIN,
        lat_max=build_talkmap.LAT_MAX,
        width_px=build_talkmap.WIDTH,
        height_px=build_talkmap.HEIGHT,
    )
    pad = 10.0
    lon_cmin, lon_cmax, lat_cmin, lat_cmax = vp.inverse_screen_box(pad_px=pad)
    x_min, y_min, x_max, y_max = -pad, -pad, vp.width_px + pad, vp.height_px + pad
    arena = PolygonClipArena()

    for _ in range(500):
        cx = rng.uniform(-175.0, 175.0)
        cy = rng.uniform(-85.0, 85.0)
        rx = rng.uniform(0.5, 18.0)
        ry = rng.uniform(0.5, 15.0)
        ring = [
            (
                cx + rx * math.cos(2.0 * math.pi * k / 16),
                cy + ry * math.sin(2.0 * math.pi * k / 16),
            )
            for k in range(16)
        ]
        culled = validate_and_cull_wgs84_ring(
            ring,
            lon_cmin,
            lon_cmax,
            lat_cmin,
            lat_cmax,
        )
        pts = [build_talkmap.project(lon, lat) for lon, lat in ring]
        ref = arena.clip_points(pts, x_min, y_min, x_max, y_max)
        if culled:
            assert ref == []
            continue
        direct = arena.clip_projected_ring(
            ring,
            vp.lon_min,
            vp.dlon,
            vp.lat_max,
            vp.dlat,
            vp.width_px,
            vp.height_px,
            x_min,
            y_min,
            x_max,
            y_max,
        )
        assert direct == ref
        # Containment invariant
        for x, y in direct:
            assert x_min - 1e-12 <= x <= x_max + 1e-12
            assert y_min - 1e-12 <= y <= y_max + 1e-12
        # Idempotence: clipping an already clipped polygon preserves area & vertices
        reclipped = arena.clip_points(direct, x_min, y_min, x_max, y_max)
        assert math.isclose(
            _shoelace_area(reclipped),
            _shoelace_area(direct),
            rel_tol=1e-12,
            abs_tol=1e-12,
        )


def test_batlowk_lut_is_bit_exact_against_matplotlib() -> None:
    """Direct batlowK.txt LUT sampling matches cmcrameri + matplotlib bit-for-bit."""
    lut = load_batlowk_lut()
    assert len(lut) == 256
    cmap = cm.batlowK

    # All 256 discrete entries plus 1,000 fractional samples across [0, 1]
    samples = [i / 255.0 for i in range(256)] + [k / 999.0 for k in range(1000)]
    samples.extend([-0.5, 1.5])
    for t in samples:
        actual = sample_listed_lut(lut, t)
        expected = tuple(float(c) for c in cmap(t))
        assert actual == expected
        assert rgba_to_hex(actual) == mcolors.to_hex(expected)


def test_wcag_contrast_algebraic_laws_and_telescopic_conservation() -> None:
    """CIE weights sum to 1; contrast satisfies symmetry, identity, bounds, and log additivity."""
    assert math.isclose(0.2126 + 0.7152 + 0.0722, 1.0, rel_tol=0.0, abs_tol=1e-15)

    # EOTF continuity at piecewise boundary 0.04045
    left = 0.04045 / 12.92
    right = ((0.04045 + 0.055) / 1.055) ** 2.4
    assert abs(left - right) < 1e-5

    c1 = (0.95, 0.90, 0.85, 1.0)
    c2 = (0.45, 0.50, 0.55, 1.0)
    c3 = (0.05, 0.06, 0.08, 1.0)
    l1, l2, l3 = (cie_relative_luminance(c) for c in (c1, c2, c3))
    assert l1 > l2 > l3

    assert wcag_contrast_ratio(c2, c2) == 1.0
    assert wcag_contrast_ratio(c1, c3) == wcag_contrast_ratio(c3, c1)
    assert 1.0 <= wcag_contrast_ratio(c1, c3) <= 21.0
    # Telescopic logarithmic contrast conservation
    lhs = math.log(wcag_contrast_ratio(c1, c3))
    rhs = math.log(wcag_contrast_ratio(c1, c2)) + math.log(wcag_contrast_ratio(c2, c3))
    assert abs(lhs - rhs) < 1e-14


def test_circle_packing_non_overlap_and_enclosure_invariants() -> None:
    """Packed circles satisfy pairwise non-overlap and target enclosure bounds."""
    topics = [(f"Q{i}", f"topic {i}", 10 + i * 7) for i in range(1, 25)]
    circles = build_expertise.pack_topics(topics)
    enc = float(build_expertise.ENCLOSURE_R)
    tol = 1e-6

    for c in circles:
        assert math.hypot(c.x, c.y) + c.r <= enc + tol
    for i in range(len(circles)):
        for j in range(i + 1, len(circles)):
            dist = math.hypot(circles[i].x - circles[j].x, circles[i].y - circles[j].y)
            assert dist >= circles[i].r + circles[j].r - tol


def test_orcid_iso7064_detects_all_single_substitutions_and_transpositions() -> None:
    """ISO/IEC 7064 MOD 11-2 detects 100% of single-digit errors and adjacent swaps."""
    base15 = "000000018588996"
    check = orcid_check_digit(base15)
    valid_digits = list(base15 + check)
    formatted = f"{''.join(valid_digits[0:4])}-{''.join(valid_digits[4:8])}-{''.join(valid_digits[8:12])}-{''.join(valid_digits[12:16])}"
    assert verify_orcid_checksum(formatted)

    # All 15*9 base substitutions + 10 check-char substitutions
    for pos in range(16):
        alphabet = "0123456789X" if pos == 15 else "0123456789"
        for ch in alphabet:
            if ch == valid_digits[pos]:
                continue
            mut = valid_digits.copy()
            mut[pos] = ch
            assert not verify_orcid_checksum("".join(mut))

    # All adjacent transpositions of distinct digits
    for pos in range(15):
        if valid_digits[pos] == valid_digits[pos + 1]:
            continue
        mut = valid_digits.copy()
        mut[pos], mut[pos + 1] = mut[pos + 1], mut[pos]
        assert not verify_orcid_checksum("".join(mut))


def test_domain_primitives_reject_invalid_and_singular_states() -> None:
    """Domain value types reject non-finite values, out-of-range fields, and bad IDs."""
    assert Wgs84Coord(8.54, 47.37).lon_deg == 8.54
    assert ScreenBox(0.0, 0.0, 10.0, 20.0).x_max == 10.0
    assert SrgbUnitColor(1.0, 0.0, 0.5).to_hex() == "#ff0080"
    assert math.isclose(LinearRgbColor(1.0, 1.0, 1.0).relative_luminance, 1.0)
    assert WikidataQid("Q97455964").value == "Q97455964"
    assert RorId("https://ror.org/05a28rw58").value == "https://ror.org/05a28rw58"
    assert Doi("10.1038/s41587-022-01288-0").value == "10.1038/s41587-022-01288-0"
    assert OrcidId("0000-0001-8588-9969").value == "0000-0001-8588-9969"

    for fn in (
        lambda: Wgs84Coord(181.0, 0.0),
        lambda: Wgs84Coord(0.0, math.nan),
        lambda: ScreenBox(math.nan, 0.0, 10.0, 10.0),
        lambda: ScreenBox(5.0, 0.0, 5.0, 10.0),
        lambda: ScreenBox(0.0, 5.0, 10.0, 5.0),
        lambda: ViewportExtent(10.0, 5.0, 0.0, 10.0, 100, 100),
        lambda: ViewportExtent(0.0, 10.0, 10.0, 5.0, 100, 100),
        lambda: ViewportExtent(0.0, 10.0, 0.0, 10.0, 0, 100),
        lambda: ViewportExtent(0.0, 10.0, 0.0, 10.0, 100, 100).inverse_screen_box(-1.0),
        lambda: ViewportExtent(0.0, 10.0, 0.0, 10.0, 100, 100).inverse_screen_box(
            0.0,
            -1.0,
        ),
        lambda: SrgbUnitColor(-0.01, 0.0, 0.0),
        lambda: LinearRgbColor(math.inf, 0.0, 0.0),
        lambda: OrcidId("not-an-orcid"),
        lambda: OrcidId("0000-0001-8588-9964"),
        lambda: WikidataQid("P123"),
        lambda: RorId("http://ror.org/05a28rw58"),
        lambda: Doi("https://doi.org/10.1000/abc"),
    ):
        with pytest.raises(ValueError):
            fn()


def test_kernels_edge_cases_and_fallbacks(monkeypatch: pytest.MonkeyPatch) -> None:
    """Cover degenerate clipping passes, spatial-grid collisions, LUT fallback, and ORCID X."""
    import importlib.util

    # project_point rejects non-finite coordinates
    with pytest.raises(ValueError, match="Non-finite"):
        project_point(math.nan, 0.0, 0.0, 1.0, 1.0, 1.0, 10.0, 10.0)

    # validate_and_cull_wgs84_ring rejects non-finite vertices
    with pytest.raises(ValueError, match="Non-finite"):
        validate_and_cull_wgs84_ring([(0.0, math.inf)], -10.0, 10.0, -10.0, 10.0)

    arena = PolygonClipArena()
    assert arena.clip_points([], 0.0, 0.0, 10.0, 10.0) == []
    with pytest.raises(ValueError, match="non-finite vertex"):
        arena.clip_points([(0.0, math.nan)], 0.0, 0.0, 10.0, 10.0)
    with pytest.raises(ValueError, match="Non-finite"):
        arena.clip_projected_ring(
            [(math.inf, 0.0)],
            0.0,
            1.0,
            1.0,
            1.0,
            10.0,
            10.0,
            0.0,
            0.0,
            10.0,
            10.0,
        )

    # Trigger empty exit after Pass 1, Pass 2, and Pass 3
    assert (
        arena.clip_points([(-5.0, 2.0), (-2.0, 5.0), (-4.0, 8.0)], 0.0, 0.0, 10.0, 10.0)
        == []
    )
    assert (
        arena.clip_points([(15.0, 2.0), (12.0, 5.0), (14.0, 8.0)], 0.0, 0.0, 10.0, 10.0)
        == []
    )
    assert (
        arena.clip_points([(2.0, -5.0), (5.0, -2.0), (8.0, -4.0)], 0.0, 0.0, 10.0, 10.0)
        == []
    )

    # Directly verify collinear segments via exact boundary-aligned quads and _clip_loaded
    arena.buf_ax = [0.0, 0.0, 5.0]
    arena.buf_ay = [2.0, 8.0, 5.0]

    # Simulate non-trivial dx == 0 crossings with a tiny wrapper on numeric comparison
    class _PassFlip(float):
        seq: list[bool]

        def __new__(cls, val: float, seq: list[bool]) -> Self:
            obj = super().__new__(cls, val)
            obj.seq = seq
            return obj

        def _next(self) -> bool:
            return self.seq.pop(0) if self.seq else True

        def __ge__(self, _other: float) -> bool:
            return self._next()

        def __le__(self, _other: float) -> bool:
            return self._next()

    def _run_collinear(xs: list[float], ys: list[float]) -> None:
        arena.buf_ax = xs
        arena.buf_ay = ys
        arena._clip_loaded(0.0, 0.0, 10.0, 10.0)

    # Pass 1 enter/exit dx == 0
    _run_collinear(
        [_PassFlip(5.0, [False, True, True]), _PassFlip(5.0, [False, True, True]), 5.0],
        [2.0, 5.0, 8.0],
    )
    # Pass 2 enter/exit dx == 0
    _run_collinear(
        [_PassFlip(5.0, [True, False, True]), _PassFlip(5.0, [True, False, True]), 5.0],
        [2.0, 5.0, 8.0],
    )
    # Pass 3 enter/exit dy == 0
    _run_collinear(
        [2.0, 5.0, 8.0],
        [_PassFlip(5.0, [False, True, True]), _PassFlip(5.0, [False, True, True]), 5.0],
    )
    # Pass 4 enter/exit dy == 0
    _run_collinear(
        [2.0, 5.0, 8.0],
        [_PassFlip(5.0, [True, False, True]), _PassFlip(5.0, [True, False, True]), 5.0],
    )

    # solve_marker_labels_soa edge cases: empty, negative/high clamping, label & disc clashes
    assert solve_marker_labels_soa([], [], [], [], 480.0) == []
    ys = solve_marker_labels_soa(
        [100.0, 100.0, 100.0, 200.0, 200.0],
        [-50.0, 100.0, 100.0, 130.0, 520.0],
        [10.0, 10.0, 10.0, 15.0, 10.0],
        [40.0, 40.0, 40.0, 40.0, 40.0],
        480.0,
    )
    assert len(ys) == 5
    # Test clamping of negative row & overflow row inside loop + negative dy branch
    ys2 = solve_marker_labels_soa(
        [50.0, 50.0, 50.0, 50.0],
        [-100.0, 100.0, 99.0, 105.0],
        [5.0, 5.0, 5.0, 5.0],
        [40.0, 40.0, 40.0, 40.0],
        10.0,
    )
    assert len(ys2) == 4
    # srgb_channel_to_linear valid + out of range
    assert math.isclose(srgb_channel_to_linear(0.0), 0.0)
    assert math.isclose(srgb_channel_to_linear(1.0), 1.0)
    with pytest.raises(ValueError, match="sRGB channel"):
        srgb_channel_to_linear(-0.1)

    # cie_relative_luminance invalid green/blue
    with pytest.raises(ValueError, match="sRGB channel"):
        cie_relative_luminance((0.5, 2.0, 0.5))
    with pytest.raises(ValueError, match="sRGB channel"):
        cie_relative_luminance((0.5, 0.5, math.nan))

    # wcag_contrast_ratio both orderings
    assert wcag_contrast_ratio((0.0, 0.0, 0.0), (1.0, 1.0, 1.0)) == 21.0
    assert wcag_contrast_ratio((1.0, 1.0, 1.0), (0.0, 0.0, 0.0)) == 21.0

    # Trigger row/hi_b clamping and blank line in batlowK.txt
    ys3 = solve_marker_labels_soa(
        [10.0, 10.0, 10.0],
        [40.0, 45.0, 400.0],
        [5.0, 5.0, 5.0],
        [30.0, 30.0, 30.0],
        100.0,
    )
    assert len(ys3) == 3
    ys4 = solve_marker_labels_soa([10.0], [100.0], [10.0], [20.0], 30.0)
    assert ys4 == [22.0]
    # Direct matplotlib fallback + blank line in batlowK.txt
    assert len(_load_batlowk_via_matplotlib()) == 256
    orig_read_text = Path.read_text

    def _read_with_blank(
        self: Path,
        encoding: str | None = None,
        errors: str | None = None,
        newline: str | None = None,
    ) -> str:
        text = orig_read_text(self, encoding=encoding, errors=errors, newline=newline)
        return ("\n" + text) if self.name == "batlowK.txt" else text

    load_batlowk_lut.cache_clear()
    monkeypatch.setattr(Path, "read_text", _read_with_blank)
    assert len(load_batlowk_lut()) == 256
    monkeypatch.setattr(Path, "read_text", orig_read_text)
    load_batlowk_lut.cache_clear()
    monkeypatch.setattr(importlib.util, "find_spec", lambda _name: None)
    assert len(load_batlowk_lut()) == 256
    load_batlowk_lut.cache_clear()
    assert len(load_batlowk_lut()) == 256

    # sample_listed_lut non-finite
    with pytest.raises(ValueError, match="Non-finite"):
        sample_listed_lut(load_batlowk_lut(), math.nan)

    # orcid_check_digit errors and 'X' check digit
    with pytest.raises(ValueError, match="15 ASCII digits"):
        orcid_check_digit("123")
    # Find a 15-digit base whose check digit is 'X'
    x_base = next(
        f"0000000000000{n:02d}"
        for n in range(100)
        if orcid_check_digit(f"0000000000000{n:02d}") == "X"
    )
    assert verify_orcid_checksum(x_base + "X")
    assert not verify_orcid_checksum("1234")
    assert not verify_orcid_checksum("00000000000000a0")
