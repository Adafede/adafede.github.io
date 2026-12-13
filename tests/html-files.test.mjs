import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import { join, relative } from "node:path";

import { htmlPages } from "../scripts/site/check-a11y.mjs";
import { htmlFiles } from "../scripts/site/html.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "htmlfiles-"));
  mkdirSync(join(root, "talks", "deep"), { recursive: true });
  mkdirSync(join(root, ".well-known"), { recursive: true });
  for (const name of [
    "index.html",
    "404.html",
    "talks/2019-01-01_SEEFELD.html",
    "talks/deep/nested.html",
    ".well-known/security.txt",
    "styles.css",
    "talks/notes.txt",
  ]) {
    writeFileSync(join(root, name), "");
  }
  return root;
}

test("finds every .html file at any depth and nothing else", (t) => {
  const root = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const found = htmlFiles(root)
    .map((p) => relative(root, p))
    .sort();

  assert.deepEqual(found, [
    "404.html",
    "index.html",
    join("talks", "2019-01-01_SEEFELD.html"),
    join("talks", "deep", "nested.html"),
  ]);
});

test("htmlPages returns sorted POSIX relative paths and excludes redirect stubs", (t) => {
  const root = fixture();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, "blog.html"),
    '<!doctype html><html><head><meta http-equiv="refresh" content="0; url=/posts.html"></head></html>',
  );

  assert.deepEqual(htmlPages(root), [
    "404.html",
    "index.html",
    "talks/2019-01-01_SEEFELD.html",
    "talks/deep/nested.html",
  ]);
});
