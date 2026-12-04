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
import sys
from pathlib import Path

from pyRdfa import pyRdfa
from rdflib import RDF, Graph, Namespace, URIRef

logger = logging.getLogger(__name__)

SITE_DIR = Path("_eleventy_site")
SITE_URL = "https://adafede.github.io"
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


def graph_problems(graph: Graph, url: str) -> list[str]:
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
    for triple in graph:
        for term in triple:
            if isinstance(term, URIRef) and str(term).startswith("http://schema.org/"):
                problems.append(f"http schema.org IRI {term}")
    for predicate in set(graph.predicates()):
        name = str(predicate).removeprefix(str(SCHEMA))
        if str(predicate).startswith(str(SCHEMA)) and name in LINK_TYPES:
            problems.append(f"HTML link type {name!r} parsed as {predicate}")
    for subject, page in graph.subject_objects(SCHEMA.mainEntityOfPage):
        # `…/talks/x.html#event` is the main entity of `…/talks/x.html`, here and
        # on the listing that links to it; any other pairing is a typo.
        entity = str(subject)
        if (
            entity.startswith(SITE_URL)
            and "#" in entity
            and entity.split("#")[0] != str(page)
        ):
            problems.append(f"{entity} has mainEntityOfPage {page}, not its own page")
    return problems


def check_site(site_dir: Path) -> list[str]:
    """Parse every page under `site_dir` and collect the problems per page."""
    problems: list[str] = []
    for path in sorted(site_dir.rglob("*.html")):
        rel = path.relative_to(site_dir).as_posix()
        url = f"{SITE_URL}/{rel}"
        html = path.read_text(encoding="utf-8")
        graph = parse_page(html, url)
        if "typeof=" in html and not any(graph.subjects(RDF.type, None)):
            # An empty graph from typed markup is a parse that failed quietly;
            # passing it would pass every check below.
            problems.append(f"{rel}: has typed RDFa but parsed to no typed node")
            continue
        problems.extend(f"{rel}: {p}" for p in graph_problems(graph, url))
    return problems


def main() -> int:
    """Check the built site; exit 2 when there is nothing built to check."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    if not (SITE_DIR / "index.html").is_file():
        logger.error("Build first: %s/index.html is missing", SITE_DIR)
        return 2
    problems = check_site(SITE_DIR)
    for problem in problems:
        logger.error(problem)
    pages = len(list(SITE_DIR.rglob("*.html")))
    logger.info("RDFa graph: %d problem(s) in %d page(s)", len(problems), pages)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
