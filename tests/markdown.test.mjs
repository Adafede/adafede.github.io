import assert from "node:assert/strict";
import test from "node:test";
import markdownIt from "markdown-it";

import {
  cssAttrEscape,
  delimitedInlineRule,
  describeTarget,
  formatYear,
  installPanelTabset,
  isoDate,
  markPdfLinks,
  monthDay,
  orDescription,
  plainText,
  readableDate,
  toDate,
  toRfc822,
} from "../src/lib/markdown.mjs";

test("delimitedInlineRule renders Pandoc superscripts and subscripts without whitespace", () => {
  const md = markdownIt();
  delimitedInlineRule(md, 0x5e, "^", "superscript", "sup");
  delimitedInlineRule(md, 0x7e, "~", "subscript", "sub");

  assert.equal(md.renderInline("MS^2^ and H~2~O"), "MS<sup>2</sup> and H<sub>2</sub>O");
  assert.equal(md.renderInline("not ^a b^ sup"), "not ^a b^ sup");
});

test("installPanelTabset handles nested fenced blocks without premature closure", () => {
  const md = markdownIt({ html: true });
  installPanelTabset(md);
  const src = [
    "::: {.panel-tabset}",
    "### English",
    "::: {.note}",
    "Inner block.",
    ":::",
    "Still English.",
    "### Français",
    "Bonjour.",
    ":::",
  ].join("\n");

  const rendered = md.render(src);
  assert.match(rendered, /lang="en"/);
  assert.match(rendered, /lang="fr"/);
  assert.match(rendered, /Still English\./);
  assert.match(rendered, /Bonjour\./);
});

test("markPdfLinks adds rel, target, and (PDF) label only when absent", () => {
  assert.equal(
    markPdfLinks('<a href="/cv.pdf">Curriculum</a>'),
    '<a href="/cv.pdf" rel="noopener noreferrer" target="_blank">Curriculum<span class="link-format"> (PDF)</span></a>',
  );
  assert.equal(
    markPdfLinks('<a href="/cv.pdf">Download PDF</a>'),
    '<a href="/cv.pdf" rel="noopener noreferrer" target="_blank">Download PDF</a>',
  );
});

test("plainText and orDescription produce single-escaped plain summaries", () => {
  assert.equal(
    plainText("Read <https://example.org> and [LOTUS](https://lotus.naturalproducts.net) for *you*."),
    "Read and LOTUS for you.",
  );
  assert.equal(
    orDescription("", {
      title: "Paper Title",
      venue: "Nature",
      authors: [{ name: "Adriano Rutz" }],
      tags: ["Metabolomics"],
    }),
    "Paper Title. Published in Nature. Authors: Adriano Rutz. Topics: Metabolomics.",
  );
});

test("cssAttrEscape escapes backslashes and double quotes", () => {
  assert.equal(cssAttrEscape('a\\b"c\nd'), 'a\\\\b\\"c d');
});

test("describeTarget distinguishes PDFs, home, internal, and external links", () => {
  assert.equal(describeTarget("/files/cv.pdf"), "PDF");
  assert.equal(describeTarget("/"), "home page");
  assert.equal(describeTarget("/posts/x.html"), "internal page");
  assert.equal(describeTarget("https://orcid.org/0000"), "external page");
});

test("date helpers coerce partial dates and return empty strings on invalid dates", () => {
  assert.equal(toDate("2019-03").toISOString(), "2019-03-01T00:00:00.000Z");
  assert.equal(readableDate("2026-02-11"), "2026-02-11");
  assert.equal(monthDay("2026-02-11"), "02-11");
  assert.equal(formatYear("2026-02-11"), "2026");
  assert.equal(isoDate("2026-02-11"), "2026-02-11T00:00:00.000Z");
  assert.equal(toRfc822("2026-02-11"), "Wed, 11 Feb 2026 00:00:00 GMT");

  for (const bad of ["not-a-date", "2026-99-99"]) {
    assert.equal(readableDate(bad), "");
    assert.equal(monthDay(bad), "");
    assert.equal(formatYear(bad), "");
    assert.equal(isoDate(bad), "");
    assert.equal(toRfc822(bad), "");
  }
});
