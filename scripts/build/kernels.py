r"""Pure numerical, geometric, colorimetric, and checksum kernels.

This module isolates hot mathematical loops from file I/O, logging, and CLI
orchestration so every kernel operates over contiguous flat data structures or
pre-allocated workspaces with zero global mutable state.

Governing equations
-------------------
1. **Equirectangular projection (`WGS84` -> `SVG` pixel coordinates):**
   $$x(\lambda) = \frac{\lambda - \lambda_{\min}}{\Delta\lambda} W, \qquad
     y(\phi) = \frac{\phi_{\max} - \phi}{\Delta\phi} H.$$
2. **Sutherland-Hodgman half-plane clipping:**
   For each bounding half-plane $H_k$ ($k \in \{1, 2, 3, 4\}$), an edge
   $(a, b)$ crossing the boundary at parameter $t \in [0, 1]$ intersects at
   $$p = a + t (b - a),$$
   with degenerate axis-aligned segments ($\Delta x = 0$ or $\Delta y = 0$)
   returning endpoint $a$ without dividing by zero.
3. **`IEC 61966-2-1` `sRGB` transfer function and `WCAG 2.1` contrast:**
   $$f(c) = \begin{cases}
     c / 12.92, & c \le 0.04045, \\
     \bigl((c + 0.055)/1.055\bigr)^{2.4}, & c > 0.04045,
   \end{cases}$$
   $$Y = 0.2126\,f(R') + 0.7152\,f(G') + 0.0722\,f(B'), \qquad
     \mathrm{CR}(c_1, c_2) = \frac{\max(Y_1, Y_2) + 0.05}{\min(Y_1, Y_2) + 0.05}.$$
   The weights sum identically to $1$ and map $[0, 1]^3 \to [0, 1]$, giving
   $\mathrm{CR} \in [1, 21]$.
4. **`ISO/IEC 7064` (`MOD 11-2`) `ORCID` check digit:**
   $$S_0 = 0, \qquad S_{k+1} = 2(S_k + d_k) \pmod{11} \quad (k = 0,\dots,14),$$
   $$r = (12 - S_{15}) \bmod 11, \qquad
     c = \begin{cases} \texttt{'X'}, & r = 10, \\ \mathrm{str}(r), & r < 10. \end{cases}$$

Complexity and memory layout
----------------------------
- `PolygonClipArena` stores vertices in Struct-of-Arrays (`SoA`) ping-pong
  `list[float]` buffers, avoiding per-edge closures and tuple boxing inside
  intermediate clipping passes. Clipping an $M$-vertex ring takes $O(M)$ time
  and $O(M)$ amortized workspace memory (zero allocations after warmup).
- `validate_and_cull_wgs84_ring` runs in $O(M)$ with $O(1)$ space and rejects
  every ring whose axis-aligned bounding box (`AABB`) falls strictly outside
  the affine pre-image of the screen clip rectangle.
- `solve_marker_labels_soa` stores marker and disc bounds in contiguous flat
  arrays and pre-filters discs by horizontal overlap before the 14-step
  vertical collision sweep.
- `load_batlowk_lut` reads the 256-entry `batlowK` perceptual table directly
  from `cmcrameri`'s bundled data file without triggering `matplotlib` import
  overhead (with a lazy fallback import if the raw text resource is absent).
"""

from __future__ import annotations

import importlib.util
import math
from collections.abc import Sequence
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

RgbaTuple = tuple[float, float, float, float]
Point2D = tuple[float, float]


def project_point(
    lon: float,
    lat: float,
    lon_min: float,
    dlon: float,
    lat_max: float,
    dlat: float,
    width: float,
    height: float,
) -> Point2D:
    """Project finite `WGS84` `(lon, lat)` degrees onto `SVG` viewport coordinates.

    Preserves exact IEEE-754 evaluation order `((lon - lon_min) / dlon * width,
    (lat_max - lat) / dlat * height)`. Raises `ValueError` for non-finite inputs.
    """
    if not (math.isfinite(lon) and math.isfinite(lat)):
        raise ValueError(f"Non-finite coordinates: ({lon!r}, {lat!r})")
    x = (lon - lon_min) / dlon * width
    y = (lat_max - lat) / dlat * height
    return x, y


def validate_and_cull_wgs84_ring(
    ring: Sequence[Sequence[float]],
    lon_clip_min: float,
    lon_clip_max: float,
    lat_clip_min: float,
    lat_clip_max: float,
) -> bool:
    """Validate finiteness of every vertex and test `AABB` exclusion in one pass.

    Returns `True` when the ring's axis-aligned bounding box lies strictly
    outside one of the four pre-image clip half-planes, proving that clipping
    yields the empty polygon. Raises `ValueError` if any vertex is non-finite.

    Complexity: $O(M)$ time, $O(1)$ auxiliary space.
    """
    min_lon = math.inf
    max_lon = -math.inf
    min_lat = math.inf
    max_lat = -math.inf
    for vertex in ring:
        lon = vertex[0]
        lat = vertex[1]
        if not (math.isfinite(lon) and math.isfinite(lat)):
            raise ValueError(f"Non-finite coordinates: ({lon!r}, {lat!r})")
        min_lon = min(min_lon, lon)
        max_lon = max(max_lon, lon)
        min_lat = min(min_lat, lat)
        max_lat = max(max_lat, lat)
    return (
        max_lon < lon_clip_min
        or min_lon > lon_clip_max
        or max_lat < lat_clip_min
        or min_lat > lat_clip_max
    )


@dataclass(slots=True)
class PolygonClipArena:
    """Reusable `SoA` ping-pong workspace for 4-plane Sutherland-Hodgman clipping.

    Avoids closure creation and per-stage tuple allocation by alternating
    writes between two flat coordinate buffer pairs `(buf_ax, buf_ay)` and
    `(buf_bx, buf_by)`. Once grown to the largest ring seen, subsequent rings
    reuse existing list storage with zero heap reallocation.
    """

    buf_ax: list[float] = field(default_factory=list)
    buf_ay: list[float] = field(default_factory=list)
    buf_bx: list[float] = field(default_factory=list)
    buf_by: list[float] = field(default_factory=list)

    def clip_points(
        self,
        pts: Sequence[Point2D],
        x_min: float,
        y_min: float,
        x_max: float,
        y_max: float,
    ) -> list[Point2D]:
        """Clip screen-space vertices `pts` against `[x_min, x_max] x [y_min, y_max]`.

        Degenerate axis-aligned boundary segments return the starting endpoint
        instead of dividing by zero. Raises `ValueError` on non-finite vertices.
        """
        ax = self.buf_ax
        ay = self.buf_ay
        ax.clear()
        ay.clear()
        append_ax = ax.append
        append_ay = ay.append
        isfinite = math.isfinite
        for x, y in pts:
            if not (isfinite(x) and isfinite(y)):
                raise ValueError("Polygon ring contains non-finite vertex")
            append_ax(x)
            append_ay(y)
        return self._clip_loaded(x_min, y_min, x_max, y_max)

    def clip_projected_ring(
        self,
        ring: Sequence[Sequence[float]],
        lon_min: float,
        dlon: float,
        lat_max: float,
        dlat: float,
        width: float,
        height: float,
        x_min: float,
        y_min: float,
        x_max: float,
        y_max: float,
    ) -> list[Point2D]:
        """Project a `WGS84` ring directly into `SoA` buffers and clip it.

        Eliminates the intermediate `list[tuple[float, float]]` produced by
        separate projection and clipping calls.
        """
        ax = self.buf_ax
        ay = self.buf_ay
        ax.clear()
        ay.clear()
        append_ax = ax.append
        append_ay = ay.append
        isfinite = math.isfinite
        for vertex in ring:
            lon = vertex[0]
            lat = vertex[1]
            if not (isfinite(lon) and isfinite(lat)):
                raise ValueError(f"Non-finite coordinates: ({lon!r}, {lat!r})")
            append_ax((lon - lon_min) / dlon * width)
            append_ay((lat_max - lat) / dlat * height)
        return self._clip_loaded(x_min, y_min, x_max, y_max)

    def _clip_loaded(
        self,
        x_min: float,
        y_min: float,
        x_max: float,
        y_max: float,
    ) -> list[Point2D]:
        """Execute four sequential half-plane passes on the pre-loaded `A` buffers."""
        ax, ay = self.buf_ax, self.buf_ay
        bx, by = self.buf_bx, self.buf_by

        if not ax:
            return []

        # Pass 1: x >= x_min (A -> B)
        bx.clear()
        by.clear()
        px = ax[-1]
        py = ay[-1]
        prev_in = px >= x_min
        for i in range(len(ax)):
            cx = ax[i]
            cy = ay[i]
            curr_in = cx >= x_min
            if curr_in:
                if not prev_in:
                    dx = cx - px
                    if dx == 0.0:
                        bx.append(px)
                        by.append(py)
                    else:
                        bx.append(x_min)
                        by.append(py + (cy - py) * (x_min - px) / dx)
                bx.append(cx)
                by.append(cy)
            elif prev_in:
                dx = cx - px
                if dx == 0.0:
                    bx.append(px)
                    by.append(py)
                else:
                    bx.append(x_min)
                    by.append(py + (cy - py) * (x_min - px) / dx)
            px, py, prev_in = cx, cy, curr_in

        if not bx:
            return []

        # Pass 2: x <= x_max (B -> A)
        ax.clear()
        ay.clear()
        px = bx[-1]
        py = by[-1]
        prev_in = px <= x_max
        for i in range(len(bx)):
            cx = bx[i]
            cy = by[i]
            curr_in = cx <= x_max
            if curr_in:
                if not prev_in:
                    dx = cx - px
                    if dx == 0.0:
                        ax.append(px)
                        ay.append(py)
                    else:
                        ax.append(x_max)
                        ay.append(py + (cy - py) * (x_max - px) / dx)
                ax.append(cx)
                ay.append(cy)
            elif prev_in:
                dx = cx - px
                if dx == 0.0:
                    ax.append(px)
                    ay.append(py)
                else:
                    ax.append(x_max)
                    ay.append(py + (cy - py) * (x_max - px) / dx)
            px, py, prev_in = cx, cy, curr_in

        if not ax:
            return []

        # Pass 3: y >= y_min (A -> B)
        bx.clear()
        by.clear()
        px = ax[-1]
        py = ay[-1]
        prev_in = py >= y_min
        for i in range(len(ax)):
            cx = ax[i]
            cy = ay[i]
            curr_in = cy >= y_min
            if curr_in:
                if not prev_in:
                    dy = cy - py
                    if dy == 0.0:
                        bx.append(px)
                        by.append(py)
                    else:
                        bx.append(px + (cx - px) * (y_min - py) / dy)
                        by.append(y_min)
                bx.append(cx)
                by.append(cy)
            elif prev_in:
                dy = cy - py
                if dy == 0.0:
                    bx.append(px)
                    by.append(py)
                else:
                    bx.append(px + (cx - px) * (y_min - py) / dy)
                    by.append(y_min)
            px, py, prev_in = cx, cy, curr_in

        if not bx:
            return []

        # Pass 4: y <= y_max (B -> result tuples)
        out: list[Point2D] = []
        out_append = out.append
        px = bx[-1]
        py = by[-1]
        prev_in = py <= y_max
        for i in range(len(bx)):
            cx = bx[i]
            cy = by[i]
            curr_in = cy <= y_max
            if curr_in:
                if not prev_in:
                    dy = cy - py
                    if dy == 0.0:
                        out_append((px, py))
                    else:
                        out_append((px + (cx - px) * (y_max - py) / dy, y_max))
                out_append((cx, cy))
            elif prev_in:
                dy = cy - py
                if dy == 0.0:
                    out_append((px, py))
                else:
                    out_append((px + (cx - px) * (y_max - py) / dy, y_max))
            px, py, prev_in = cx, cy, curr_in

        return out


def solve_marker_labels_soa(
    xs: Sequence[float],
    ys: Sequence[float],
    radii: Sequence[float],
    half_widths: Sequence[float],
    height: float,
) -> list[float]:
    r"""Resolve non-overlapping vertical label positions using a 2D spatial grid.

    Stores both marker discs and placed labels in 16 px vertical row buckets so
    each candidate `y` step inspects only locally overlapping entries with
    inline interval inequalities (zero `abs()` calls, zero per-marker list
    allocations). Preserves exact tie-breaking parity with the original
    rank-ordered greedy placement algorithm.

    Complexity: $O(N^2)$ worst-case when all markers share a vertical band;
    $O(N \\cdot k)$ typical where $k \\ll N$ is local vertical-band density.
    """
    n = len(xs)
    if n == 0:
        return []

    bucket_h = 16.0
    inv_bucket_h = 1.0 / bucket_h
    n_buckets = int(height * inv_bucket_h) + 2

    disc_lo_x = [xs[i] - radii[i] - 4.0 for i in range(n)]
    disc_hi_x = [xs[i] + radii[i] + 4.0 for i in range(n)]
    disc_lo_y = [ys[i] - radii[i] - 6.0 for i in range(n)]
    disc_hi_y = [ys[i] + radii[i] + 6.0 for i in range(n)]

    # Pre-bin discs into vertical row buckets overlapping [disc_lo_y, disc_hi_y].
    disc_buckets: list[list[tuple[float, float, float, float, float, float]]] = [
        [] for _ in range(n_buckets)
    ]
    for j in range(n):
        lo_b = int(disc_lo_y[j] * inv_bucket_h)
        hi_b = int(disc_hi_y[j] * inv_bucket_h)
        lo_b = max(lo_b, 0)
        if hi_b >= n_buckets:
            hi_b = n_buckets - 1
        entry = (
            xs[j],
            ys[j],
            disc_lo_x[j],
            disc_hi_x[j],
            disc_lo_y[j],
            disc_hi_y[j],
        )
        for b in range(lo_b, hi_b + 1):
            disc_buckets[b].append(entry)

    # Maintain placed labels in vertical row buckets covering [py - 14, py + 14].
    label_buckets: list[list[tuple[float, float, float]]] = [
        [] for _ in range(n_buckets)
    ]
    label_ys: list[float] = [0.0] * n
    y_cap = height - 8.0

    for i in range(n):
        x = xs[i]
        y = ys[i]
        radius = radii[i]
        hw = half_widths[i]
        lo_x = x - hw
        hi_x = x + hw
        hw_pad = hw + 6.0
        self_x_lo = x - 0.5
        self_x_hi = x + 0.5
        self_y_lo = y - 0.5
        self_y_hi = y + 0.5

        base_y = y + radius + 14.0
        label_y = min(y_cap, base_y)

        for step in range(14):
            candidate_y = base_y + step * 15.0
            if candidate_y > y_cap:
                break
            label_y = candidate_y

            row = max(0, int(candidate_y * inv_bucket_h))

            clashed = False
            l_bucket = label_buckets[row]
            for px, py, pw in l_bucket:
                dx = px - x
                if dx < 0.0:
                    dx = -dx
                if dx < hw_pad + pw:
                    dy = py - label_y
                    if dy < 0.0:
                        dy = -dy
                    if dy < 14.0:
                        clashed = True
                        break

            if not clashed:
                d_bucket = disc_buckets[row]
                for dx, dy, dlx, dhx, dly, dhy in d_bucket:
                    if self_x_lo < dx < self_x_hi and self_y_lo < dy < self_y_hi:
                        continue
                    if lo_x < dhx and hi_x > dlx and dly < label_y < dhy:
                        clashed = True
                        break

            if not clashed:
                break

        lo_b = max(0, int((label_y - 14.0) * inv_bucket_h))
        hi_b = min(n_buckets - 1, int((label_y + 14.0) * inv_bucket_h))
        rec = (x, label_y, hw)
        for b in range(lo_b, hi_b + 1):
            label_buckets[b].append(rec)
        label_ys[i] = label_y

    return label_ys


def srgb_channel_to_linear(value: float) -> float:
    """Linearize one `sRGB` channel in `[0, 1]` per `IEC 61966-2-1` / `WCAG 2.1`.

    Raises `ValueError` for non-finite values or values outside `[0, 1]`.
    """
    if not math.isfinite(value) or value < 0.0 or value > 1.0:
        raise ValueError(f"sRGB channel out of [0, 1]: {value!r}")
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


def cie_relative_luminance(rgba: Sequence[float]) -> float:
    r"""Compute `WCAG 2.1` relative luminance $Y \in [0, 1]$ for `sRGB` input."""
    r = rgba[0]
    g = rgba[1]
    b = rgba[2]
    if not (math.isfinite(r) and 0.0 <= r <= 1.0):
        raise ValueError(f"sRGB channel out of [0, 1]: {r!r}")
    if not (math.isfinite(g) and 0.0 <= g <= 1.0):
        raise ValueError(f"sRGB channel out of [0, 1]: {g!r}")
    if not (math.isfinite(b) and 0.0 <= b <= 1.0):
        raise ValueError(f"sRGB channel out of [0, 1]: {b!r}")
    lr = r / 12.92 if r <= 0.04045 else ((r + 0.055) / 1.055) ** 2.4
    lg = g / 12.92 if g <= 0.04045 else ((g + 0.055) / 1.055) ** 2.4
    lb = b / 12.92 if b <= 0.04045 else ((b + 0.055) / 1.055) ** 2.4
    return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb


def wcag_contrast_ratio(first: Sequence[float], second: Sequence[float]) -> float:
    """Compute `WCAG 2.1` contrast ratio in `[1, 21]` between two `sRGB` colors."""
    a = cie_relative_luminance(first)
    b = cie_relative_luminance(second)
    if a >= b:
        return (a + 0.05) / (b + 0.05)
    return (b + 0.05) / (a + 0.05)


def rgba_to_hex(rgba: Sequence[float]) -> str:
    """Format an `sRGB` tuple in `[0, 1]` as lowercase `#rrggbb`."""
    return (
        f"#{round(rgba[0] * 255.0):02x}"
        f"{round(rgba[1] * 255.0):02x}"
        f"{round(rgba[2] * 255.0):02x}"
    )


def _load_batlowk_via_matplotlib() -> tuple[RgbaTuple, ...]:
    """Fallback loader importing `cmcrameri` and `matplotlib` only if needed."""
    import matplotlib.colors as mcolors
    from cmcrameri import cm

    cmap: mcolors.Colormap = cm.batlowK
    return tuple(
        (float(r), float(g), float(b), float(a))
        for r, g, b, a in (cmap(i / 255.0) for i in range(256))
    )


@lru_cache(maxsize=1)
def load_batlowk_lut() -> tuple[RgbaTuple, ...]:
    """Load the 256-row `batlowK` perceptual `RGBA` lookup table without `matplotlib`.

    Reads `cmaps/batlowK.txt` directly via `importlib.util.find_spec("cmcrameri")`,
    avoiding ~1.1 s of `matplotlib`/`numpy` import overhead while producing
    bit-identical IEEE-754 `float64` entries.
    """
    spec = importlib.util.find_spec("cmcrameri")
    if spec is not None and spec.origin is not None:
        lut_path = Path(spec.origin).parent / "cmaps" / "batlowK.txt"
        if lut_path.is_file():
            rows: list[RgbaTuple] = []
            for line in lut_path.read_text(encoding="utf-8").splitlines():
                stripped = line.strip()
                if not stripped:
                    continue
                r, g, b = map(float, stripped.split())
                rows.append((r, g, b, 1.0))
            if len(rows) == 256:
                return tuple(rows)
    return _load_batlowk_via_matplotlib()


def sample_listed_lut(lut: Sequence[RgbaTuple], value: float) -> RgbaTuple:
    r"""Sample a discrete lookup table using `matplotlib.colors.ListedColormap` semantics.

    For table length $N$ and finite parameter $t$, indices map as
    $i = 0$ for $t < 0$, $i = N - 1$ for $t \ge 1$, and $i = \lfloor t N \rfloor$
    otherwise.
    """
    if not math.isfinite(value):
        raise ValueError(f"Non-finite colormap parameter: {value!r}")
    if value < 0.0:
        return lut[0]
    n = len(lut)
    if value >= 1.0:
        return lut[n - 1]
    return lut[int(value * n)]


def orcid_check_digit(digits15: str) -> str:
    """Compute the `ISO/IEC 7064` (`MOD 11-2`) check character for 15 base digits."""
    if len(digits15) != 15 or not digits15.isascii() or not digits15.isdigit():
        raise ValueError(f"Expected exactly 15 ASCII digits, got: {digits15!r}")
    total = 0
    for ch in digits15:
        total = ((total + ord(ch) - 48) * 2) % 11
    result = (12 - total) % 11
    return "X" if result == 10 else str(result)


def verify_orcid_checksum(orcid: str) -> bool:
    """Verify an `ORCID` string's check digit per `ISO/IEC 7064` (`MOD 11-2`)."""
    digits = orcid.replace("-", "")
    if len(digits) != 16:
        return False
    base = digits[:15]
    if not (base.isascii() and base.isdigit()):
        return False
    return digits[15] == orcid_check_digit(base)
