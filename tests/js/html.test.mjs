import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  elementText,
  escapeHtml,
  firstElement,
  htmlText,
  parseTagAttrs,
  removeComments,
  removeScriptAndStyle,
  resolveBuiltFile,
} from "../../src/lib/html.mjs";

test("extracts text without exposing executable or style contents", () => {
  assert.equal(
    htmlText(
      "<p>Safe <strong>text</strong><script>alert(1)</script><style>x{}</style></p>",
    ),
    "Safe text",
  );
});

test("uses HTML parsing rather than treating angle brackets as tags blindly", () => {
  assert.equal(htmlText("1 < 2 &amp; 3 > 2"), "1 < 2 & 3 > 2");
});

test("can preserve spacing at markup boundaries for link labels", () => {
  assert.equal(
    htmlText("Read<strong>PDF</strong>now", { separateTags: true }),
    "Read PDF now",
  );
});

test("finds the first matching HTML element independent of tag case", () => {
  const image = firstElement('<P>intro</P><IMG SRC="/cover.webp">', "img");
  assert.equal(
    image?.attrs.find(({ name }) => name === "src")?.value,
    "/cover.webp",
  );
  assert.equal(
    elementText("<P>first <b>paragraph</b></P><P>second</P>", "p"),
    "first paragraph",
  );
});

test("removes script and style elements including mixed-case and unclosed tags", () => {
  const result = removeScriptAndStyle(
    "<!doctype html><html><head><STYLE>secret</STYLE></head><body><SCRIPT>bad()</SCRIPT><main>ok</main><script>unclosed()",
  );
  assert.doesNotMatch(result, /secret|bad\(\)|unclosed\(\)/);
  assert.match(result, /<main>ok<\/main>/);
});

test("removes HTML comments iteratively so new comment boundaries do not survive", () => {
  // Removing the inner comment exposes a complete outer comment; a single
  // pass would leave that newly formed comment behind.
  const crafted = "a<!<!-- -->--b-->e";
  assert.equal(removeComments(crafted), "ae");
  assert.equal(htmlText(`<p>${crafted}</p>`), "ae");
});

test("parseTagAttrs handles quoted, unquoted, boolean, entities, and quoted attribute lookalikes", () => {
  const attrs = parseTagAttrs(
    '<IMG SRC="/a&amp;b.png" width=100 title=\'alt="fake"\' data-flag sandbox alt="real" alt="dup"/>',
  );
  assert.equal(attrs.get("src"), "/a&b.png");
  assert.equal(attrs.get("width"), "100");
  assert.equal(attrs.get("title"), 'alt="fake"');
  assert.equal(attrs.get("data-flag"), "");
  assert.equal(attrs.has("sandbox"), true);
  assert.equal(attrs.get("alt"), "real");
});

test("escapeHtml escapes HTML specials", () => {
  assert.equal(
    escapeHtml(`<a href="x" title='y'>&</a>`),
    "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
  );
});

test("resolveBuiltFile maps URL pathnames and rejects malformed escapes", (t) => {
  const root = mkdtempSync(join(tmpdir(), "resolve-built-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "dir"), { recursive: true });
  writeFileSync(join(root, "dir", "index.html"), "");

  assert.equal(resolveBuiltFile(root, "/")?.target, "/index.html");
  assert.equal(resolveBuiltFile(root, "/dir/")?.target, "/dir/index.html");
  assert.equal(resolveBuiltFile(root, "/dir")?.target, "/dir/index.html");
  assert.equal(resolveBuiltFile(root, "/missing")?.target, "/missing.html");
  assert.equal(resolveBuiltFile(root, "/bad%zz"), null);
});
