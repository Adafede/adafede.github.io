import assert from "node:assert/strict";
import test from "node:test";
import markdownIt from "markdown-it";

import { parseBib } from "../../src/lib/bib.mjs";
import {
  buildReferencesHtml,
  citoPredicate,
  extractReferencesList,
  installCitationPlugin,
  selfCitation,
  yearSuffix,
  yearSuffixes,
} from "../../src/lib/citations.mjs";

test("citoPredicate maps known snake_case predicates and camelCases unknown ones", () => {
  assert.equal(citoPredicate("cites_as_data_source"), "citesAsDataSource");
  assert.equal(citoPredicate("USES_METHOD_IN"), "usesMethodIn");
  assert.equal(citoPredicate("custom_relation"), "customRelation");
});

test("selfCitation synthesizes a self-citation entry when required metadata exist", () => {
  const self = selfCitation({
    title: "My Post",
    doi: "10.59350/abc",
    pubDate: "2025-08-04T00:00:00Z",
    authors: [{ name: "Adriano Rutz" }],
  });
  assert.deepEqual(self, {
    key: "rutz2025",
    type: "article",
    fields: {
      author: "Adriano Rutz",
      year: "2025",
      month: "August 4",
      title: "My Post",
      doi: "10.59350/abc",
      url: "https://doi.org/10.59350/abc",
    },
  });
  assert.equal(selfCitation({ title: "No DOI" }), null);
  assert.equal(
    selfCitation({ title: "Bad Date", doi: "10.1/x", pubDate: "not-a-date" }),
    null,
  );
});

test("yearSuffix covers a-z and wraps past 26 without returning undefined", () => {
  assert.equal(yearSuffix(0), "a");
  assert.equal(yearSuffix(25), "z");
  assert.equal(yearSuffix(26), "aa");
  assert.equal(yearSuffix(27), "ab");
  assert.equal(yearSuffix(51), "az");
  assert.equal(yearSuffix(54), "bc");
});

test("yearSuffixes assigns deterministic suffixes sorted by detexed title", () => {
  const entries = parseBib(`
    @article{k1, author = {Rutz, Adriano}, year = {2024}, title = {Zebra}}
    @article{k2, author = {Rutz, Adriano}, year = {2024}, title = {Alpha}}
    @article{k3, author = {Rutz, Adriano}, year = {2025}, title = {Beta}}
  `);
  const suffixes = yearSuffixes(["k1", "k2", "k3"], entries);
  assert.equal(suffixes.get("k2"), "a");
  assert.equal(suffixes.get("k1"), "b");
  assert.equal(suffixes.has("k3"), false);
});

test("buildReferencesHtml detexes DOIs and falls back to referenceDoi from URLs", () => {
  const entries = parseBib(`
    @article{detexed, author = {Doe, Jane}, year = {2024}, title = {D1}, journal = {J}, doi = {10.1000/a\\_b}}
    @misc{urlfallback, author = {Doe, Jane}, year = {2024}, title = {D2}, url = {https://doi.org/10.1000/from-url}}
  `);
  const cited = new Map([
    ["detexed", new Set(["uses_dataset"])],
    ["urlfallback", new Set()],
  ]);
  const { html } = buildReferencesHtml(cited, entries, {});
  assert.match(html, /resource="https:\/\/doi\.org\/10\.1000\/a_b"/);
  assert.match(html, /resource="https:\/\/doi\.org\/10\.1000\/from-url"/);
});

test("extractReferencesList deduplicates DOIs case-insensitively and filters self-DOI", () => {
  const html = [
    '<div class="csl-entry"><a href="https://doi.org/10.1000/ABC">1</a> [cito:citesAsDataSource]</div>',
    '<div class="csl-entry"><a href="https://doi.org/10.1000/abc">2</a> [cito:discusses]</div>',
    '<div class="csl-entry"><a href="https://doi.org/10.59350/OWN">self</a></div>',
  ].join("");
  const refs = extractReferencesList(html, "10.59350/own");
  assert.deepEqual(refs, [
    {
      url: "https://doi.org/10.1000/ABC",
      doi: "10.1000/ABC",
      cito: ["citesAsDataSource"],
    },
  ]);
});

test("installCitationPlugin renders inline CiTO links and populates env.references", () => {
  const entries = parseBib(
    "@article{Rutz2022, author = {Rutz, Adriano}, year = {2022}, title = {LOTUS}, journal = {eLife}, doi = {10.7554/eLife.70780}}",
  );
  const md = markdownIt({ html: true });
  installCitationPlugin(md, () => entries);
  const env = { frontmatter: {} };
  const html = md.render("See [@uses_dataset:Rutz2022].", env);
  assert.match(html, /property="cito:usesDataset"/);
  assert.match(html, />Rutz 2022</);
  assert.match(env.references, /id="ref-Rutz2022"/);
  assert.match(env.references, /\[cito:usesDataset\]/);
});
