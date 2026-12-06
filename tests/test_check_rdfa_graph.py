"""Tests for scripts/site/check_rdfa_graph.py, on inline markup."""

from __future__ import annotations

from pathlib import Path

from scripts.site.check_rdfa_graph import check_site, graph_problems, parse_page

URL = "https://adafede.github.io/talks/x.html"


def _problems(body: str) -> list[str]:
    html = f'<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>{body}</body></html>'
    return graph_problems(parse_page(html, URL))


def test_fragment_entity_with_main_entity_of_page_is_sound() -> None:
    assert not _problems(
        f'<span vocab="https://schema.org/" typeof="WebPage" resource="{URL}"></span>'
        f'<article vocab="https://schema.org/" typeof="Event" resource="{URL}#event">'
        f'<link property="mainEntityOfPage" href="{URL}" />'
        '<span property="performer" typeof="Person" resource="https://www.wikidata.org/entity/Q1">'
        '<span property="name">A</span></span></article>',
    )


def test_one_iri_as_page_and_event_is_reported() -> None:
    problems = _problems(
        f'<article vocab="https://schema.org/" typeof="Event" resource="{URL}">'
        f'<span property="name" typeof="WebPage" resource="{URL}">x</span></article>',
    )
    assert any("both WebPage and Event" in p for p in problems)


def test_about_on_author_reverses_the_link_and_is_reported() -> None:
    problems = _problems(
        f'<article vocab="https://schema.org/" typeof="ScholarlyArticle" resource="{URL}#a">'
        '<span property="author" typeof="Person" about="https://www.wikidata.org/entity/Q1">'
        '<span property="name">A</span></span></article>',
    )
    assert any("reversed link" in p for p in problems)


def test_http_schema_namespace_is_reported() -> None:
    problems = _problems(
        '<div vocab="http://schema.org/" typeof="Person"><span property="name">A</span></div>',
    )
    assert any("http schema.org IRI" in p for p in problems)


def test_main_entity_of_another_page_is_reported() -> None:
    problems = _problems(
        f'<div vocab="https://schema.org/" typeof="Event" resource="{URL}#event">'
        '<link property="mainEntityOfPage" href="https://adafede.github.io/other.html" /></div>',
    )
    assert any("not its own page" in p for p in problems)


def test_bare_link_type_under_schema_vocab_is_reported() -> None:
    problems = _problems(
        f'<div vocab="https://schema.org/" typeof="Event" resource="{URL}#event">'
        '<a rel="sameAs noopener" href="https://example.org/">x</a></div>',
    )
    assert any("'noopener'" in p for p in problems)


def test_link_type_next_to_property_is_ignored_and_sound() -> None:
    assert not _problems(
        f'<div vocab="https://schema.org/" typeof="Event" resource="{URL}#event">'
        '<a property="sameAs" rel="sameAs noopener" href="https://example.org/">x</a>'
        '<a property="" rel="noopener noreferrer" href="https://example.org/y">y</a></div>',
    )


def test_cross_page_webpage_and_event_iri_collision_is_reported(tmp_path: Path) -> None:
    """An IRI declared as WebPage on one page and Event on another must fail."""
    talks_dir = tmp_path / "talks"
    talks_dir.mkdir(parents=True)
    (talks_dir / "x.html").write_text(
        '<!DOCTYPE html><html lang="en"><head><title>X</title></head><body>'
        f'<span vocab="https://schema.org/" typeof="WebPage" resource="{URL}"></span>'
        f'<article vocab="https://schema.org/" typeof="Event" resource="{URL}#event">'
        '<span property="name">X</span></article></body></html>',
        encoding="utf-8",
    )
    (tmp_path / "talks.html").write_text(
        '<!DOCTYPE html><html lang="en"><head><title>Talks</title></head><body>'
        f'<ul vocab="https://schema.org/"><li typeof="Event" resource="{URL}">'
        '<span property="name">X</span></li></ul></body></html>',
        encoding="utf-8",
    )
    problems = check_site(tmp_path)
    assert any("both WebPage" in p and "and Event" in p for p in problems)
