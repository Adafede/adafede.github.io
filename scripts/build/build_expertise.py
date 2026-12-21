"""Build the "areas of expertise" circle packing for the Eleventy build.

A SPARQL query against QLever scores topics by where they appear in the
Wikidata record — asserted on the person, used as a main subject of their
works, or derived from one — and circlify packs a circle per topic, sized by
that score. The circles link to their Wikidata items.

  * the query runs on demand (`--refresh`), and its result is committed to
    `data/expertise.json` so builds stay offline and reproducible;
  * the SVG is inlined as an include (`build/includes/expertise.njk`) so it
    follows the page's `prefers-color-scheme` tokens;
  * the drawing is marked decorative and the topics are repeated as a focusable
    list underneath so keyboard and screen-reader users reach every topic.

Run: uv run python -m scripts.build.build_expertise [--refresh]
"""

from __future__ import annotations

import argparse
import json
import logging
import math
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Sequence
from html import escape
from typing import Any

import circlify as _circlify_module
import matplotlib.colors as mcolors
from circlify import Circle
from cmcrameri import cm

from scripts.build import paths

logger = logging.getLogger(__name__)

ROOT = paths.PROJECT_ROOT
CACHE = paths.DATA_DIR / "expertise.json"
OUT = paths.BUILD_INCLUDES_DIR / "expertise.njk"

QID = "Q97455964"
ENDPOINT = "https://qlever.dev/api/wikidata"
LIMIT = 18
SCALE_POWER = 2.0
ENCLOSURE_R = 300

# Shrink each tangent circle by GAP/2 (viewBox units) so strokes never collide.
GAP = 3.0

PREFIXES = """\
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
"""

SCORE_QUERY = (
    PREFIXES
    + f"""
SELECT ?score ?topic ?topicLabel WHERE {{
  {{ SELECT (SUM(?score_) AS ?score) ?topic WHERE {{
    {{ SELECT (64 AS ?score_) ?topic WHERE {{ <http://www.wikidata.org/entity/{QID}> wdt:P101 ?topic . }} }}
    UNION {{ SELECT (32 AS ?score_) ?topic WHERE {{ ?work wdt:P50 <http://www.wikidata.org/entity/{QID}> ; wdt:P921 ?topic . }} }}
    UNION {{ SELECT (16 AS ?score_) ?topic WHERE {{ ?work wdt:P50 <http://www.wikidata.org/entity/{QID}> ; (wdt:P921/wdt:P279) ?topic . }} }}
    UNION {{ SELECT (8 AS ?score_) ?topic WHERE {{ ?work wdt:P50 <http://www.wikidata.org/entity/{QID}> ; (wdt:P921/wdt:P279/wdt:P279) ?topic . }} }}
    UNION {{ SELECT (32 AS ?score_) ?topic WHERE {{ ?work wdt:P50 <http://www.wikidata.org/entity/{QID}> ; wdt:P4510 ?topic . }} }}
    UNION {{ SELECT (16 AS ?score_) ?topic WHERE {{ ?work wdt:P50 <http://www.wikidata.org/entity/{QID}> ; (wdt:P4510/wdt:P279) ?topic . }} }}
    UNION {{ SELECT (8 AS ?score_) ?topic WHERE {{ ?work wdt:P50 <http://www.wikidata.org/entity/{QID}> ; (wdt:P4510/wdt:P279/wdt:P279) ?topic . }} }}
  }} GROUP BY ?topic }}
  ?topic rdfs:label ?topicLabel .
  FILTER(LANG(?topicLabel) = "en")
}}
ORDER BY DESC(?score)
LIMIT {LIMIT}
"""
)


def qid_of(uri: str) -> str:
    """The Wikidata QID at the end of an entity URI."""
    return uri.rsplit("/", 1)[-1]


def refresh() -> dict[str, Any]:
    """Query QLever for topic scores and return the cache payload."""
    url = ENDPOINT + "?" + urllib.parse.urlencode({"query": SCORE_QUERY})
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/sparql-results+json",
            "User-Agent": "expertise/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=120) as response:
        bindings = json.load(response)["results"]["bindings"]
    return {
        "qid": QID,
        "source": ENDPOINT,
        "topics": [
            [
                qid_of(b["topic"]["value"]),
                b["topicLabel"]["value"],
                int(float(b["score"]["value"])),
            ]
            for b in bindings
        ],
    }


def display_label(label: str) -> str:
    """Wikidata returns these lowercase for scientific terms.

    Capitalise the first letter of a label that is entirely lowercase, and
    leave anything already carrying an internal capital alone — that is what
    separates "metabolomics", which wants a capital, from "msConvert", whose
    lowercase m is part of the name.
    """
    if not label:
        return label
    if any(c.isupper() for c in label):
        return label
    return label[:1].upper() + label[1:]


def wrap(label: str, radius: float) -> list[str]:
    """Break a label to fit inside its circle, widest line first."""
    per_line = max(4, int(radius / 5.4))
    lines: list[str] = []
    current = ""
    for word in label.split(" "):
        candidate = f"{current} {word}".strip()
        if len(candidate) > per_line and current:
            lines.append(current)
            current = word
        else:
            current = candidate
    if current:
        lines.append(current)
    return lines


def font_size(lines: list[str], radius: float) -> int:
    """Largest size that keeps the block inside the circle."""
    widest = max((len(line) for line in lines), default=1)
    by_height = (radius * 1.35) / (max(1, len(lines)) * 1.2)
    by_width = (radius * 1.7) / (widest * 0.56)
    return max(7, min(26, int(min(by_height, by_width))))


# CSS default fill on .expertise__pack must match INK_DARK.
INK_DARK = "#000000"
INK_LIGHT = "#ffffff"
_INK_DARK_RGBA = mcolors.to_rgba(INK_DARK)
_INK_LIGHT_RGBA = mcolors.to_rgba(INK_LIGHT)


def _channel_luminance(value: float) -> float:
    """Linearise one sRGB channel in `[0, 1]` per WCAG 2.1 / IEC 61966-2-1."""
    if not math.isfinite(value) or value < 0.0 or value > 1.0:
        raise ValueError(f"sRGB channel out of [0, 1]: {value!r}")
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


def relative_luminance(rgba: Sequence[float]) -> float:
    """WCAG 2.1 relative luminance for RGB/RGBA channels in `[0, 1]`."""
    red, green, blue = (_channel_luminance(c) for c in rgba[:3])
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def contrast_ratio(first: Sequence[float], second: Sequence[float]) -> float:
    """WCAG 2.1 contrast ratio between two colours, in `[1, 21]`."""
    a, b = relative_luminance(first), relative_luminance(second)
    return (max(a, b) + 0.05) / (min(a, b) + 0.05)


def ink_for(rgba: Sequence[float]) -> str:
    """Return `INK_DARK` or `INK_LIGHT`, whichever has higher WCAG contrast against `rgba`."""
    dark = contrast_ratio(rgba, _INK_DARK_RGBA)
    light = contrast_ratio(rgba, _INK_LIGHT_RGBA)
    return INK_DARK if dark >= light else INK_LIGHT


def pack_topics(topics: Sequence[Sequence[Any]]) -> list[Circle]:
    """Pack `(qid, label, score)` entries into circles sized by `score ** SCALE_POWER`.

    Raises `ValueError` if any score is non-finite or non-positive.
    """
    if not topics:
        return []
    items = []
    for qid, _, raw_score in topics:
        score = float(raw_score)
        if not math.isfinite(score) or score <= 0.0:
            raise ValueError(f"Topic {qid!r} has invalid score: {raw_score!r}")
        items.append({"id": qid, "datum": score**SCALE_POWER})
    circles = _circlify_module.circlify(
        items,
        show_enclosure=False,
        target_enclosure=Circle(x=0, y=0, r=ENCLOSURE_R),
    )
    circles.sort(key=lambda c: -c.r)
    return circles


def _render_circle_svg(
    circle: Circle,
    qid: str,
    label: str,
    score: Any,
    rgba: Sequence[float],
    center: float,
) -> list[str]:
    text = display_label(label)
    cx, cy = center + circle.x, center + circle.y
    r = max(1.0, circle.r - GAP / 2)
    fill = mcolors.to_hex(rgba)
    ink = ink_for(rgba)
    lines = wrap(text, r)
    size = font_size(lines, r)
    leading = size * 1.18
    top = cy - ((len(lines) - 1) * leading) / 2
    fill_attr = "" if ink == INK_DARK else f' fill="{ink}"'

    # tabindex="-1" keeps the aria-hidden decorative SVG out of the tab order.
    parts = [
        (
            f'<a href="https://www.wikidata.org/wiki/{qid}" tabindex="-1">'
            f"<title>{escape(text)} — score {score}</title>"
        ),
        f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r:.1f}" fill="{fill}"/>',
    ]
    if len(lines) == 1:
        parts.append(
            f'<text x="{cx:.1f}" y="{top:.1f}" font-size="{size}"{fill_attr}>'
            f"{escape(lines[0])}</text></a>",
        )
    else:
        parts.append(f'<text font-size="{size}"{fill_attr}>')
        parts.extend(
            f'<tspan x="{cx:.1f}" y="{top + i * leading:.1f}">{escape(line)}</tspan>'
            for i, line in enumerate(lines)
        )
        parts.append("</text></a>")
    return parts


def _render_topic_list(topics: Sequence[Sequence[Any]]) -> list[str]:
    parts = ['<ol class="expertise__list">']
    for qid, label, score in topics:
        parts.append(
            f'<li property="knowsAbout" typeof="Thing" resource="wd:{qid}">'
            f'<a property="url sameAs" href="https://www.wikidata.org/wiki/{qid}">'
            f'<span property="name">{escape(display_label(label))}</span></a>'
            f'<span class="expertise__score">{score}</span></li>',
        )
    parts.append("</ol>")
    return parts


def render(data: dict[str, Any]) -> str:
    """Render the decorative SVG circle-packing diagram and focusable topic list."""
    topics = data["topics"]
    meta = {qid: (label, score) for qid, label, score in topics}
    circles = pack_topics(topics)
    cmap: mcolors.Colormap = cm.batlowK
    denom = max(1, len(circles) - 1)

    parts = [
        '<div class="expertise">',
        (
            f'<svg class="expertise__pack" viewBox="0 0 {ENCLOSURE_R * 2} {ENCLOSURE_R * 2}" '
            'aria-hidden="true" focusable="false" '
            'xmlns="http://www.w3.org/2000/svg">'
        ),
    ]
    for index, circle in enumerate(circles):
        ex = circle.ex
        qid = (
            ex
            if isinstance(ex, str)
            else (ex or {}).get("id", getattr(circle, "id", ""))
        )
        if not isinstance(qid, str) or qid not in meta:
            continue
        label, score = meta[qid]
        rgba = cmap(1 - index / denom)
        parts.extend(_render_circle_svg(circle, qid, label, score, rgba, ENCLOSURE_R))
    parts.append("</svg>")
    parts.extend(_render_topic_list(topics))
    parts.append("</div>")
    return "\n".join(parts)


def main(argv: list[str] | None = None) -> int:
    """Build the expertise include from the QLever cache or `--refresh`."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--refresh",
        action="store_true",
        help="re-query QLever and rewrite the cache",
    )
    args = parser.parse_args([] if argv is None else argv)

    if args.refresh:
        try:
            data = refresh()
        except (
            urllib.error.URLError,
            TimeoutError,
            json.JSONDecodeError,
            KeyError,
            ValueError,
        ) as exc:
            logger.error("  ! refresh failed (%s); cache untouched", exc)
            return 1
        CACHE.parent.mkdir(parents=True, exist_ok=True)
        CACHE.write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + "\n",
            "utf-8",
        )
        logger.info("  + data/expertise.json (%d topics)", len(data["topics"]))
    elif CACHE.exists():
        data = json.loads(CACHE.read_text("utf-8"))
    else:
        logger.error("  ! no cache at %s; run with --refresh", CACHE)
        return 1

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(render(data) + "\n", "utf-8")
    logger.info(
        "  + build/includes/expertise.njk (%d circles)",
        len(data["topics"]),
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
