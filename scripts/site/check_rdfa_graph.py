"""Parse the built site's RDFa and fail on graphs that say the wrong thing.

check-rdfa.mjs only checks that every prefix a page uses is declared. That
passes on markup that parses into the wrong triples: an `about` that turns
"this article has this author" into "this author has this article", or a talk
whose IRI is also the WebPage the breadcrumb describes. Those only show up once
the RDFa is actually parsed, so this parses it with pyRdfa, the W3C reference
processor, and checks the graph itself:

  * no IRI is both a WebPage and the thing the page is about;
  * no Person is the subject of `author` or `performer` (a reversed link);
  * no `http://schema.org/` IRI (the site uses the https namespace);
  * an entity's `mainEntityOfPage` is the page its fragment IRI belongs to.
  * no HTML link type (`noopener`, `me`, …) reaches the graph as a property:
    under a schema.org `vocab`, a bare `rel` token is one (src/lib/rdfaRel.mjs).

Run: uv run python scripts/site/check_rdfa_graph.py
"""

from __future__ import annotations

import io
import logging
import re
import sys
from pathlib import Path

from pyRdfa import pyRdfa
from rdflib import RDF, Graph, Namespace, URIRef

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[2]
SITE_DIR = ROOT / "_eleventy_site"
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


def _check_site_with_count(site_dir: Path) -> tuple[list[str], int]:
    """Parse every page under `site_dir` and check per-page and cross-page graphs."""
    problems: list[str] = []
    webpages: dict[URIRef, set[str]] = {}
    things: dict[URIRef, list[tuple[str, str]]] = {}
    pages = 0
    for path in sorted(site_dir.rglob("*.html")):
        pages += 1
        rel = path.relative_to(site_dir).as_posix()
        url = f"{SITE_URL}/{rel}"
        html = path.read_text(encoding="utf-8")
        graph = parse_page(html, url)
        if _TYPED_TAG_RE.search(html) and not any(graph.subjects(RDF.type, None)):
            # An empty graph from typed markup is a parse that failed quietly;
            # passing it would pass every check below.
            problems.append(f"{rel}: has typed RDFa but parsed to no typed node")
            continue
        problems.extend(f"{rel}: {p}" for p in graph_problems(graph))
        for subject in graph.subjects(RDF.type, SCHEMA.WebPage):
            if isinstance(subject, URIRef):
                webpages.setdefault(subject, set()).add(rel)
        for subject, obj in graph.subject_objects(RDF.type):
            if isinstance(subject, URIRef) and obj in PAGE_THINGS:
                things.setdefault(subject, []).append(
                    (rel, str(obj).removeprefix(str(SCHEMA))),
                )

    for iri in sorted(set(webpages) & set(things), key=str):
        page_refs = webpages[iri]
        for rel, kind in things[iri]:
            if rel in page_refs:
                continue  # Already reported as a per-page clash above.
            problems.append(
                f"{rel}: {iri} is both WebPage (on {', '.join(sorted(page_refs))}) and {kind}",
            )
    return problems, pages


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
