import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  detex,
  inlineCitation,
  parseAuthors,
  parseBib,
  referenceDoi,
  renderReference,
} from "../../src/lib/bib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bib = parseBib(
  readFileSync(join(here, "..", "..", "content", "posts", "references.bib"), "utf-8"),
);

const entry = (body) => parseBib(body).get("k");

test("detex composes TeX accents to precomposed characters", () => {
  assert.equal(detex('R{\\"u}tz'), "Rütz");
  // \v{s} is š; ő takes \H{o}. Worth pinning, because the two differ by one
  // character and both spellings turn up in Central European author names.
  assert.equal(detex("Erd{\\v{s}}ly"), "Erdšly");
  assert.equal(detex("Erd{\\H{o}}ly"), "Erdőly");
  assert.equal(detex('Schr{\\"o}dinger'), "Schrödinger");
  // Normalised to NFC, so the rendered text matches Quarto's code point for
  // code point and not merely to the eye.
  assert.equal(detex('R{\\"u}tz').charCodeAt(1), 0x00fc);
});

test("detex drops the remaining TeX rather than printing it", () => {
  assert.equal(detex("X-ray \\emph{study}"), "X-ray study");
  assert.equal(detex("a {b} c"), "a b c");
});

test("detex distinguishes cedilla from caron and expands TeX letters", () => {
  // `\c` is the cedilla; `\v` is the caron. They were once mapped together,
  // which turned every cedilla into the wrong diacritic.
  assert.equal(detex("fa{\\c{c}}ade"), "façade");
  assert.equal(detex("Erd{\\v{s}}ly"), "Erdšly");
  assert.equal(detex("S{\\o}ren"), "Søren");
  assert.equal(detex("{\\aa}ngstr{\\\"o}m"), "ångström");
});

test("an entry with no author renders its year alone", () => {
  assert.equal(inlineCitation({ fields: { year: "2024" } }), "2024");
});

test("an unknown citation says so rather than rendering undefined", () => {
  assert.equal(inlineCitation(undefined), "???");
});

test("author counts decide the citation form", () => {
  const one = entry("@article{k, author = {Rutz, Adriano}, year = {2024}}");
  const two = entry(
    "@article{k, author = {Rutz, Adriano and Bach, Sara}, year = {2024}}",
  );
  const many = entry(
    "@article{k, author = {Rutz, Adriano and Bach, Sara and Ott, Urs and Zen, Yan and Wu, Li}, year = {2024}}",
  );

  assert.equal(inlineCitation(one), "Rutz 2024");
  assert.equal(inlineCitation(two), "Rutz and Bach 2024");
  assert.equal(inlineCitation(many), "Rutz et al. 2024");
});

test("a year-less entry falls back to n.d. rather than an empty year", () => {
  assert.equal(
    inlineCitation(entry("@misc{k, author = {Rutz, Adriano}}")),
    "Rutz n.d.",
  );
});

test("a year suffix disambiguates same-author same-year citations", () => {
  const cited = entry("@article{k, author = {Rutz, Adriano}, year = {2024}}");
  assert.equal(inlineCitation(cited, "a"), "Rutz 2024a");
  // A missing year stays n.d. rather than growing a dangling suffix.
  const undated = entry("@misc{k, author = {Rutz, Adriano}}");
  assert.equal(inlineCitation(undated, "a"), "Rutz n.d.");
});

test("quoted and bare BibTeX values parse like braced ones", () => {
  const parsed = entry(
    '@article{k, title = "A {B} C", year = 2024, month = may}',
  );
  assert.deepEqual(parsed.fields, {
    title: "A {B} C",
    year: "2024",
    month: "may",
  });
});

test("parseAuthors splits on the BibTeX author separator and detexes", () => {
  assert.deepEqual(parseAuthors('R{\\"u}tz, Adriano and Bach, Sara'), [
    "Rütz, Adriano",
    "Bach, Sara",
  ]);
  assert.deepEqual(parseAuthors(""), []);
  // A family name that is literally "and" survives, because the split needs
  // whitespace on both sides and `{and}` supplies a brace on the left.
  assert.deepEqual(parseAuthors("Rutz, Adriano and {and} Orr"), [
    "Rutz, Adriano",
    "and Orr",
  ]);
});

test("an article renders author, year, title, journal and DOI", () => {
  const rendered = renderReference(
    entry(
      "@article{k, author = {Rutz, Adriano}, year = {2024}, title = {A small study}, " +
        "journal = {Journal of Testing}, volume = {3}, doi = {10.1234/abc}}",
    ),
  );

  assert.match(rendered, /^Rutz, Adriano\. 2024\./);
  assert.match(rendered, /“A Small Study\.”/);
  assert.match(
    rendered,
    /<em class="csl-journal">Journal of Testing<\/em> 3\./,
  );
  assert.match(rendered, /https:\/\/doi\.org\/10\.1234\/abc/);
});

test("author names are HTML-escaped like every other field", () => {
  const rendered = renderReference(
    entry(
      "@article{k, author = {{AT&T <Labs>} and Doe, J}, year = {2024}, title = {T}, journal = {J}}",
    ),
  );
  assert.doesNotMatch(rendered, /<Labs>/);
  assert.match(rendered, /AT&amp;T &lt;Labs&gt;/);
});

test("a containerless entry puts its title in the italic container slot", () => {
  const rendered = renderReference(
    entry(
      "@misc{k, author = {Rutz, Adriano}, year = {2024}, title = {A preprint}, publisher = {bioRxiv}}",
    ),
  );
  assert.match(rendered, /<em class="csl-title">A Preprint\.<\/em>/);
});

test("page ranges elide the shared leading digits", () => {
  // The comparison is against what renderReference produces for 647--656
  // versus 647--700, which share a different number of leading digits.
  const elided = renderReference(
    entry(
      "@inproceedings{k, author = {Rutz, Adriano}, year = {2024}, booktitle = {Proc}, pages = {647--656}}",
    ),
  );
  const notElided = renderReference(
    entry(
      "@inproceedings{k, author = {Rutz, Adriano}, year = {2024}, booktitle = {Proc}, pages = {647--700}}",
    ),
  );

  assert.match(elided, /647–56/);
  assert.match(notElided, /647–700/);
});

test("a noble particle is demoted after the given name", () => {
  // The .bib stores this author given-first; Chicago reads family-first, so
  // the particle moves behind the given name rather than leading the entry.
  const alone = renderReference(
    entry(
      "@article{k, author = {von Csefalvay, Chris}, year = {2024}, title = {T}, journal = {J}}",
    ),
  );
  const withCoauthor = renderReference(
    entry(
      "@article{k, author = {von Csefalvay, Chris and Bach, Sara}, year = {2024}, title = {T}, journal = {J}}",
    ),
  );

  assert.match(alone, /^Csefalvay, Chris von\. 2024\./);
  assert.match(withCoauthor, /^Csefalvay, Chris von, and Sara Bach\. 2024\./);
});

test("every entry in the real .bib renders without an empty string", () => {
  for (const [key, value] of bib) {
    const rendered = renderReference(value);
    assert.ok(rendered.trim().length > 0, `${key} rendered empty`);
    assert.doesNotMatch(
      rendered,
      /undefined|NaN|\[object/,
      `${key} leaked a placeholder`,
    );
  }
});

test("detex unescapes the TeX specials BibTeX fields carry", () => {
  assert.equal(detex("10.1000/abc\\_def"), "10.1000/abc_def");
  assert.equal(detex("50\\% \\& \\#1"), "50% & #1");
});

test("referenceDoi keeps parentheses and undoes HTML escaping", () => {
  const doi = "10.1002/(SICI)1097-0258(19980815)17:15<1661::AID>3.0.CO;2-2";
  const rendered = renderReference(
    entry(`@article{k, author = {Doe, J}, year = {1998}, title = {T}, journal = {J}, doi = {${doi}}}`),
  );
  assert.equal(referenceDoi(rendered), doi);
  assert.equal(referenceDoi("<p>no link</p>"), null);
});

test("renderReference falls back to n.d. when year is missing", () => {
  const rendered = renderReference(
    entry("@misc{k, author = {Rutz, Adriano}, title = {Working Paper}}"),
  );
  assert.match(rendered, /^Rutz, Adriano\. n\.d\./);
});

test("renderReference does not double trailing sentence punctuation on titles", () => {
  const question = renderReference(
    entry("@article{k, author = {Doe, J}, year = {2024}, title = {Why?}, journal = {J}}"),
  );
  const bang = renderReference(
    entry("@article{k, author = {Doe, J}, year = {2024}, title = {Done!}, journal = {J}}"),
  );
  const dot = renderReference(
    entry("@article{k, author = {Doe, J}, year = {2024}, title = {Already.}, journal = {J}}"),
  );
  assert.match(question, /“Why\?”/);
  assert.doesNotMatch(question, /\?\./);
  assert.match(bang, /“Done!”/);
  assert.doesNotMatch(bang, /!\./);
  assert.match(dot, /“Already\.”/);
  assert.doesNotMatch(dot, /\.\./);
});

test("renderReference omits trailing comma on @inproceedings with empty tail and no publisher", () => {
  const rendered = renderReference(
    entry("@inproceedings{k, author = {Doe, J}, year = {2024}, title = {Talk}, booktitle = {Proc}}"),
  );
  assert.match(rendered, /<em class="csl-booktitle">Proc<\/em>\.$/);
  assert.doesNotMatch(rendered, /,<\/em>|,<\/em> $|Proc<\/em>,$/);
});

test("parseBib handles unterminated quoted fields without corrupting the last character", () => {
  const parsed = entry('@misc{k, title = "Unterminated}');
  assert.equal(parsed?.fields.title, "Unterminated}");
});

test("parseBib and detex handle escaped braces and escaped quotes", () => {
  const parsed = entry(
    '@article{k, title = {Foo \\{Bar\\} and "Q"}, note = "Say \\"hi\\" here", year = {2024}}',
  );
  assert.equal(parsed?.fields.year, "2024");
  assert.equal(detex(parsed?.fields.title), 'Foo {Bar} and "Q"');
  assert.equal(detex('a \\{b\\} c'), "a {b} c");
});

test("formatAuthors demotes multi-word noble particles such as van der", () => {
  const rendered = renderReference(
    entry(
      "@article{k, author = {van der Hooft, Justin J. J. and Rutz, Adriano}, year = {2024}, title = {T}, journal = {J}}",
    ),
  );
  assert.match(rendered, /^Hooft, Justin J\. J\. van der, and Adriano Rutz\. 2024\./);
});
