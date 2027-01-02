r"""Parse the built site's RDFa and fail on graphs that say the wrong thing.

`scripts/checks/rdfa.mjs` validates prefix declarations and `CURIE` syntax.
This module parses every built `HTML` page with `pyRdfa` (`W3C` reference
processor) across a bounded `ProcessPoolExecutor` for sites with at least 16
pages, reconstructing deterministic per-page and cross-page graph checks:

  * no `IRI` is both a `schema:WebPage` and a content entity type;
  * no `schema:Person` is the subject of `schema:author` or `schema:performer`;
  * no `http://schema.org/` `IRI` appears (only `https://schema.org/`);
  * every fragment entity's `schema:mainEntityOfPage` names its own page;
  * no bare `HTML` link type (`noopener`, `me`, ...) reaches the graph as a
    `schema.org` property.

Complexity: $O(\sum_p |D_p|)$ total parse work scaled across
$\min(\text{cores}, 8)$ worker processes; workers read directly from disk to
minimize `IPC` serialization.

Run: uv run python -m scripts.checks.rdfa_graph
"""

from __future__ import annotations

import io
import logging
import os
import re
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from pyRdfa import pyRdfa
from rdflib import RDF, Graph, Namespace, URIRef

from scripts.build.paths import DIST_DIR

logger = logging.getLogger(__name__)

SITE_DIR = DIST_DIR
SITE_URL = "https://adafede.github.io"
_TYPED_TAG_RE = re.compile(r"<[^>]*\btypeof=", re.IGNORECASE)
SCHEMA = Namespace("https://schema.org/")
PAGE_THINGS = frozenset(
    SCHEMA[name]
    for name in (
        "BlogPosting",
        "Course",
        "CreativeWork",
        "Event",
        "Person",
        "ScholarlyArticle",
    )
)


# HTML link types (https://html.spec.whatwg.org/#linkTypes) that are not
# schema.org properties: under a schema.org vocab each one would read as one.
LINK_TYPES = frozenset(
    {
        "alternate",
        "bookmark",
        "canonical",
        "dns-prefetch",
        "external",
        "help",
        "icon",
        "manifest",
        "me",
        "modulepreload",
        "next",
        "nofollow",
        "noopener",
        "noreferrer",
        "opener",
        "pingback",
        "preconnect",
        "prefetch",
        "preload",
        "prev",
        "privacy-policy",
        "search",
        "stylesheet",
        "tag",
        "terms-of-service",
    },
)


def parse_page(html: str, url: str) -> Graph:
    """Return the RDFa graph of one HTML page, resolved against its public URL.

    The media type is given, not sniffed: a stream carries none, pyRdfa then
    falls back to XML, and a page that is not well-formed XML parses to an
    empty graph with no error at all.
    """
    return pyRdfa(base=url, media_type="text/html").graph_from_source(io.StringIO(html))


def graph_problems(graph: Graph) -> list[str]:
    """List what is wrong with one page's graph; empty when it is sound."""
    problems: list[str] = []
    for subject in set(graph.subjects(RDF.type, SCHEMA.WebPage)):
        clash = sorted(
            str(t).removeprefix(str(SCHEMA))
            for t in graph.objects(subject, RDF.type)
            if t in PAGE_THINGS
        )
        if clash:
            problems.append(f"{subject} is both WebPage and {', '.join(clash)}")
    for prop in (SCHEMA.author, SCHEMA.performer):
        for subject in set(graph.subjects(prop, None)):
            if (subject, RDF.type, SCHEMA.Person) in graph:
                problems.append(f"{subject} is a Person with {prop} (reversed link)")
    http_iris: set[str] = set()
    for triple in graph:
        for term in triple:
            if isinstance(term, URIRef) and str(term).startswith("http://schema.org/"):
                http_iris.add(str(term))
    for iri in sorted(http_iris):
        problems.append(f"http schema.org IRI {iri}")
    for predicate in set(graph.predicates()):
        name = str(predicate).removeprefix(str(SCHEMA))
        if str(predicate).startswith(str(SCHEMA)) and name in LINK_TYPES:
            problems.append(f"HTML link type {name!r} parsed as {predicate}")
    for subject, page in graph.subject_objects(SCHEMA.mainEntityOfPage):
        # `…/talks/x.html#event` is the main entity of `…/talks/x.html`, here and
        # on the listing that links to it; any other pairing is a typo.
        entity = str(subject)
        if (
            entity.startswith(f"{SITE_URL}/")
            and "#" in entity
            and entity.split("#")[0] != str(page)
        ):
            problems.append(f"{entity} has mainEntityOfPage {page}, not its own page")
    return problems


_PARALLEL_THRESHOLD = 16


def _check_single_page(
    task: tuple[str, str],
) -> tuple[str, list[str], list[str], list[tuple[str, str]]]:
    """Parse and validate one HTML page in a worker process.

    Reads the file directly from `(site_dir, rel)` so worker IPC transfers only
    small path strings and extracted `IRI` summaries rather than full HTML.
    """
    site_dir_str, rel = task
    path = Path(site_dir_str) / rel
    url = f"{SITE_URL}/{rel}"
    html = path.read_text(encoding="utf-8")
    graph = parse_page(html, url)
    if _TYPED_TAG_RE.search(html) and not any(graph.subjects(RDF.type, None)):
        # An empty graph from typed markup is a parse that failed quietly;
        # passing it would pass every check below.
        return rel, [f"{rel}: has typed RDFa but parsed to no typed node"], [], []
    page_problems = [f"{rel}: {p}" for p in graph_problems(graph)]
    page_webpages = [
        str(subject)
        for subject in graph.subjects(RDF.type, SCHEMA.WebPage)
        if isinstance(subject, URIRef)
    ]
    page_things = [
        (str(subject), str(obj).removeprefix(str(SCHEMA)))
        for subject, obj in graph.subject_objects(RDF.type)
        if isinstance(subject, URIRef) and obj in PAGE_THINGS
    ]
    return rel, page_problems, page_webpages, page_things


def _check_site_with_count(site_dir: Path) -> tuple[list[str], int]:
    """Parse every page under `site_dir` and check per-page and cross-page graphs.

    Uses a bounded `ProcessPoolExecutor` when the site has at least
    `_PARALLEL_THRESHOLD` HTML pages to saturate multi-core `html5lib`/`pyRdfa`
    parsing; smaller fixture sites run in-process to avoid pool spawn overhead.
    """
    html_paths = sorted(site_dir.rglob("*.html"))
    tasks = [(str(site_dir), p.relative_to(site_dir).as_posix()) for p in html_paths]
    if len(tasks) >= _PARALLEL_THRESHOLD:
        max_workers = min(os.cpu_count() or 1, 8, len(tasks))
        chunksize = max(2, len(tasks) // max(1, max_workers * 2))
        with ProcessPoolExecutor(max_workers=max_workers) as pool:
            results = list(pool.map(_check_single_page, tasks, chunksize=chunksize))
    else:
        results = [_check_single_page(task) for task in tasks]

    problems: list[str] = []
    webpages: dict[URIRef, set[str]] = {}
    things: dict[URIRef, list[tuple[str, str]]] = {}
    for rel, page_problems, page_webpages, page_things in results:
        problems.extend(page_problems)
        for iri in page_webpages:
            webpages.setdefault(URIRef(iri), set()).add(rel)
        for iri, kind in page_things:
            things.setdefault(URIRef(iri), []).append((rel, kind))

    for iri in sorted(set(webpages) & set(things), key=str):
        page_refs = webpages[iri]
        for rel, kind in things[iri]:
            if rel in page_refs:
                continue  # Already reported as a per-page clash above.
            problems.append(
                f"{rel}: {iri} is both WebPage (on {', '.join(sorted(page_refs))}) and {kind}",
            )
    return problems, len(html_paths)


def check_site(site_dir: Path) -> list[str]:
    """Parse every page under `site_dir` and collect the problems per page."""
    problems, _ = _check_site_with_count(site_dir)
    return problems


def main() -> int:
    """Check the built site; exit 2 when there is nothing built to check."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    if not (SITE_DIR / "index.html").is_file():
        logger.error("Build first: %s/index.html is missing", SITE_DIR)
        return 2
    problems, pages = _check_site_with_count(SITE_DIR)
    for problem in problems:
        logger.error(problem)
    logger.info("RDFa graph: %d problem(s) in %d page(s)", len(problems), pages)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
