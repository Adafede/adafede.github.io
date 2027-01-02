r"""Strongly-typed domain primitives with enforced physical and registry invariants.

Mathematical formulation
------------------------
Every coordinate, viewport, color vector, and persistent scholarly identifier
inhabits a strictly constrained mathematical domain:

- Geodetic coordinates on the `WGS84` ellipsoid satisfy
  $(\lambda, \phi) \in [-180^\circ, 180^\circ] \times [-90^\circ, 90^\circ]$
  with $\lambda, \phi \in \mathbb{R}$ (finite IEEE-754 `float64`).
- Equirectangular viewport projection maps $(\lambda, \phi) \mapsto (x, y)$ via
  $$x = \frac{\lambda - \lambda_{\min}}{\lambda_{\max} - \lambda_{\min}} W, \qquad
    y = \frac{\phi_{\max} - \phi}{\phi_{\max} - \phi_{\min}} H.$$
  Its exact inverse maps a padded screen rectangle
  $[-p, W + p] \times [-p, H + p]$ onto the `WGS84` pre-image bounding box
  $[\lambda_0, \lambda_1] \times [\phi_0, \phi_1]$.
- Nonlinear `sRGB` triples satisfy $(R', G', B', A) \in [0, 1]^4$ and are
  distinct by type from linearized `CIE` 1931 tristimulus triples
  $(R, G, B) \in [0, 1]^3$ so cross-space arithmetic cannot occur implicitly.
- `ORCID` identifiers conform to `ISO/IEC 7064` (`MOD 11-2`) over
  $\mathbb{Z}_{11}$.

Assumptions and validity regime
-------------------------------
All types are immutable (`frozen=True`) and use `slots=True` to eliminate
per-instance `__dict__` heap allocations and enforce value semantics. Non-finite
values (`NaN`, `±inf`) and out-of-range fields raise `ValueError` at
construction time.

Complexity and memory layout
----------------------------
Construction and validation are $O(1)$ time and $O(1)$ space per instance
(bounded string length for identifiers).
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass

from scripts.build.kernels import verify_orcid_checksum

_ORCID_RE = re.compile(r"^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$")
_QID_RE = re.compile(r"^Q\d+$")
_ROR_RE = re.compile(r"^https://ror\.org/0[a-z0-9]{6}\d{2}$")
_DOI_RE = re.compile(r"^10\.\d{4,9}/\S+$")


def _require_finite_range(name: str, value: float, low: float, high: float) -> None:
    """Validate that `value` is finite and lies in `[low, high]`."""
    if not math.isfinite(value) or value < low or value > high:
        raise ValueError(f"{name} out of [{low}, {high}]: {value!r}")


@dataclass(frozen=True, slots=True)
class Wgs84Coord:
    """Geodetic coordinate pair `(lon_deg, lat_deg)` on the `WGS84` datum.

    Domain invariants: finite longitude in `[-180, 180]` and latitude in
    `[-90, 90]`. Complexity: $O(1)$ time and space.
    """

    lon_deg: float
    lat_deg: float

    def __post_init__(self) -> None:
        _require_finite_range("longitude", self.lon_deg, -180.0, 180.0)
        _require_finite_range("latitude", self.lat_deg, -90.0, 90.0)


@dataclass(frozen=True, slots=True)
class ScreenBox:
    """Axis-aligned screen-space clipping rectangle `[x_min, x_max] x [y_min, y_max]`.

    Domain invariants: finite coordinates with `x_min < x_max` and
    `y_min < y_max`. Complexity: $O(1)$ time and space.
    """

    x_min: float
    y_min: float
    x_max: float
    y_max: float

    def __post_init__(self) -> None:
        for name, val in (
            ("x_min", self.x_min),
            ("y_min", self.y_min),
            ("x_max", self.x_max),
            ("y_max", self.y_max),
        ):
            if not math.isfinite(val):
                raise ValueError(f"Non-finite {name}: {val!r}")
        if self.x_min >= self.x_max:
            raise ValueError(f"Invalid horizontal span: [{self.x_min}, {self.x_max}]")
        if self.y_min >= self.y_max:
            raise ValueError(f"Invalid vertical span: [{self.y_min}, {self.y_max}]")


@dataclass(frozen=True, slots=True)
class ViewportExtent:
    """Equirectangular map viewport mapping `WGS84` degrees to `SVG` pixels.

    Precomputes spans `dlon = lon_max - lon_min` and `dlat = lat_max - lat_min`
    so inner-loop projection avoids repeated subtraction. Complexity: $O(1)$.
    """

    lon_min: float
    lon_max: float
    lat_min: float
    lat_max: float
    width_px: int
    height_px: int

    def __post_init__(self) -> None:
        _require_finite_range("lon_min", self.lon_min, -180.0, 180.0)
        _require_finite_range("lon_max", self.lon_max, -180.0, 180.0)
        _require_finite_range("lat_min", self.lat_min, -90.0, 90.0)
        _require_finite_range("lat_max", self.lat_max, -90.0, 90.0)
        if self.lon_min >= self.lon_max:
            raise ValueError(
                f"Invalid longitude extent: [{self.lon_min}, {self.lon_max}]",
            )
        if self.lat_min >= self.lat_max:
            raise ValueError(
                f"Invalid latitude extent: [{self.lat_min}, {self.lat_max}]",
            )
        if self.width_px <= 0 or self.height_px <= 0:
            raise ValueError(
                f"Viewport dimensions must be positive: ({self.width_px}, {self.height_px})",
            )

    @property
    def dlon(self) -> float:
        """Longitude span in degrees (`lon_max - lon_min`)."""
        return self.lon_max - self.lon_min

    @property
    def dlat(self) -> float:
        """Latitude span in degrees (`lat_max - lat_min`)."""
        return self.lat_max - self.lat_min

    def inverse_screen_box(
        self,
        pad_px: float = 0.0,
        safety_deg: float = 1e-9,
    ) -> tuple[float, float, float, float]:
        r"""Compute conservative `WGS84` pre-image bounds for padded screen clipping.

        Because the equirectangular projection is strictly affine and separable
        in longitude and latitude, the pre-image of
        $[-p, W + p] \times [-p, H + p]$ is the exact rectangle
        $[\lambda_0 - \varepsilon, \lambda_1 + \varepsilon] \times
         [\phi_0 - \varepsilon, \phi_1 + \varepsilon]$.
        The $\varepsilon = 10^{-9}$ degree margin guarantees that boundary-touching
        edges are never culled early under IEEE-754 rounding.
        """
        if not math.isfinite(pad_px) or pad_px < 0.0:
            raise ValueError(f"Invalid screen padding: {pad_px!r}")
        if not math.isfinite(safety_deg) or safety_deg < 0.0:
            raise ValueError(f"Invalid safety margin: {safety_deg!r}")
        lon_pad = (pad_px / self.width_px) * self.dlon + safety_deg
        lat_pad = (pad_px / self.height_px) * self.dlat + safety_deg
        return (
            self.lon_min - lon_pad,
            self.lon_max + lon_pad,
            self.lat_min - lat_pad,
            self.lat_max + lat_pad,
        )


@dataclass(frozen=True, slots=True)
class SrgbUnitColor:
    """Gamma-encoded `IEC 61966-2-1` `sRGB` color with unit-interval channels.

    Separates nonlinear display-referred values from `LinearRgbColor` so linear
    luminance formulas cannot accidentally mix color spaces.
    """

    r: float
    g: float
    b: float
    a: float = 1.0

    def __post_init__(self) -> None:
        _require_finite_range("sRGB red", self.r, 0.0, 1.0)
        _require_finite_range("sRGB green", self.g, 0.0, 1.0)
        _require_finite_range("sRGB blue", self.b, 0.0, 1.0)
        _require_finite_range("alpha", self.a, 0.0, 1.0)

    def to_hex(self) -> str:
        """Format RGB channels as lowercase `#rrggbb` matching `matplotlib.colors.to_hex`."""
        return (
            f"#{round(self.r * 255.0):02x}"
            f"{round(self.g * 255.0):02x}"
            f"{round(self.b * 255.0):02x}"
        )


@dataclass(frozen=True, slots=True)
class LinearRgbColor:
    """Linearized `CIE 1931` scene-referred RGB color in `[0, 1]^3`."""

    r: float
    g: float
    b: float

    def __post_init__(self) -> None:
        _require_finite_range("linear red", self.r, 0.0, 1.0)
        _require_finite_range("linear green", self.g, 0.0, 1.0)
        _require_finite_range("linear blue", self.b, 0.0, 1.0)

    @property
    def relative_luminance(self) -> float:
        """Compute `WCAG 2.1` relative luminance $Y = 0.2126R + 0.7152G + 0.0722B$."""
        return 0.2126 * self.r + 0.7152 * self.g + 0.0722 * self.b


@dataclass(frozen=True, slots=True)
class OrcidId:
    """Validated `ORCID` identifier conforming to `ISO/IEC 7064` (`MOD 11-2`)."""

    value: str

    def __post_init__(self) -> None:
        if not _ORCID_RE.match(self.value):
            raise ValueError(f"Malformed ORCID syntax: {self.value!r}")
        if not verify_orcid_checksum(self.value):
            raise ValueError(f"Invalid ORCID ISO 7064 checksum: {self.value!r}")


@dataclass(frozen=True, slots=True)
class WikidataQid:
    """Validated Wikidata item identifier (`Q<digits>`)."""

    value: str

    def __post_init__(self) -> None:
        if not _QID_RE.match(self.value):
            raise ValueError(f"Malformed Wikidata QID: {self.value!r}")


@dataclass(frozen=True, slots=True)
class RorId:
    """Validated `ROR` organization identifier URL."""

    value: str

    def __post_init__(self) -> None:
        if not _ROR_RE.match(self.value):
            raise ValueError(f"Malformed ROR identifier: {self.value!r}")


@dataclass(frozen=True, slots=True)
class Doi:
    """Validated bare `DOI` string (`10.<registrant>/<suffix>`)."""

    value: str

    def __post_init__(self) -> None:
        if not _DOI_RE.match(self.value):
            raise ValueError(f"Malformed DOI: {self.value!r}")
