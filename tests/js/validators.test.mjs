import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parseDeclaredUvDeps } from "../../scripts/checks/agent-docs.mjs";
import { checkDocument } from "../../scripts/checks/document.mjs";
import { findLocalPaths } from "../../scripts/checks/no-local-paths.mjs";

const scripts = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "checks");

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function run(checker, dir) {
  return spawnSync(process.execPath, [join(scripts, checker), dir], {
    encoding: "utf-8",
  });
}

for (const checker of ["links.mjs", "rdfa.mjs", "document.mjs"]) {
  test(`${checker} fails on a directory with no pages`, (t) => {
    const result = run(checker, tempDir(t, "empty-site-"));
    assert.equal(result.status, 2);
    assert.match(result.stderr, /no \.html files/);
  });

  test(`${checker} fails with a message when the directory is missing`, () => {
    const result = run(checker, join(tmpdir(), "no-such-site-dir-for-test"));
    assert.equal(result.status, 2);
    assert.match(result.stderr, /no such directory/);
    assert.doesNotMatch(result.stderr, /ENOENT/);
  });
}

test("check-links reports broken internal links and malformed percent-escapes", (t) => {
  const dir = tempDir(t, "bad-escape-site-");
  writeFileSync(
    join(dir, "index.html"),
    '<a href="/x%zz.html">x</a><a href="/missing.html">m</a><a href="/index.html">home</a>',
  );
  const result = run("links.mjs", dir);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /2 dead internal link/);
  assert.match(result.stdout, /\/x%zz\.html/);
  assert.match(result.stdout, /\/missing\.html/);
});

test("check-links accepts entity-encoded mailto URIs", (t) => {
  const dir = tempDir(t, "encoded-mailto-site-");
  writeFileSync(
    join(dir, "index.html"),
    '<a href="&#109;&#97;&#105;&#108;&#116;&#111;&#58;&#97;&#64;&#98;&#46;&#99;">Email</a>',
  );
  const result = run("links.mjs", dir);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /0 dead internal link/);
});

test("check-document flags missing meta description and double-escaped entities", (t) => {
  const issues = checkDocument(
    '<!DOCTYPE html><html lang="en"><head><title>T</title>' +
      '<meta name="description" content="l&amp;#39;test"></head><body><h1>T</h1></body></html>',
  );
  assert.ok(issues.some((i) => /double-escaped/i.test(i)));

  const dir = tempDir(t, "bad-doc-site-");
  writeFileSync(
    join(dir, "index.html"),
    '<!DOCTYPE html><html lang="en"><head><title>T</title></head><body><main><h1>T</h1></main></body></html>',
  );
  const result = run("document.mjs", dir);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /meta description/i);
});

test("check-document flags links that open a new tab, with or without noopener", () => {
  const page = (link) =>
    '<!DOCTYPE html><html lang="en"><head><title>T</title>' +
    `<meta name="description" content="d"></head><body><main><h1>T</h1>${link}</main></body></html>`;
  for (const target of ["_blank", "other"]) {
    const issues = checkDocument(
      page(`<a href="https://x.org/" target="${target}" rel="noopener">x</a>`),
    );
    assert.ok(issues.some((i) => /new browsing context/.test(i)), target);
  }
  assert.ok(
    !checkDocument(page('<a href="https://x.org/" rel="external">x</a>')).some(
      (i) => /browsing context/.test(i),
    ),
  );
});

test("check-document flags one link name leading to two places, and not one leading to one", () => {
  const page = (links) =>
    '<!DOCTYPE html><html lang="en"><head><title>T</title>' +
    `<meta name="description" content="d"></head><body><main><h1>T</h1>${links}</main></body></html>`;
  const ambiguous = checkDocument(
    page('<a href="/a.pdf">Slides (PDF)</a> <a href="/b.pdf">Slides (PDF)</a>'),
  );
  assert.ok(ambiguous.some((i) => /lead to 2 different places/.test(i)));
  const named = checkDocument(
    page(
      '<a href="/a.pdf" aria-label="Slides (PDF) — Talk A">Slides (PDF)</a> ' +
        '<a href="/b.pdf" aria-label="Slides (PDF) — Talk B">Slides (PDF)</a> ' +
        '<a href="/c">Home</a> <a href="/c">Home</a>',
    ),
  );
  assert.ok(!named.some((i) => /different places/.test(i)));
});

test("check-document supports boolean sandbox, unquoted img attrs, and entity-decoded aria-label ambiguity", () => {
  const valid = checkDocument(
    '<!DOCTYPE html><html lang="en"><head><title>T</title>' +
      '<meta name="description" content="d"><link rel="canonical" href="https://example.org/"></head>' +
      '<body><a class="skip-link" href="#main">Skip</a><main id="main"><h1>Heading</h1>' +
      '<img src="/x.png" width=100 height=100 alt=ok>' +
      '<iframe title="Demo" sandbox src="/embed"></iframe></main></body></html>',
  );
  assert.deepEqual(valid, []);

  const ambiguous = checkDocument(
    '<!DOCTYPE html><html lang="en"><head><title>T</title>' +
      '<meta name="description" content="d"><link rel="canonical" href="https://example.org/"></head>' +
      '<body><a class="skip-link" href="#main">Skip</a><main id="main"><h1>Heading</h1>' +
      '<a href="/one" aria-label="A &amp; B">First</a>' +
      '<a href="/two">A &amp; B</a></main></body></html>',
  );
  assert.ok(ambiguous.some((i) => /lead to 2 different places/.test(i)));
});

test("agent-endpoints.mjs exits 2 with Build first on missing or empty output directory", (t) => {
  const missing = run("agent-endpoints.mjs", join(tmpdir(), "no-such-site-dir-for-test"));
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Build first/);

  const empty = run("agent-endpoints.mjs", tempDir(t, "empty-endpoints-dir-"));
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /Build first/);
});

test("check-agent-endpoints fails when advertised endpoints are absent from built output", (t) => {
  const dir = tempDir(t, "empty-endpoints-site-");
  writeFileSync(join(dir, "index.html"), "<html></html>");
  const result = run("agent-endpoints.mjs", dir);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /not in the build/);
});

test("findLocalPaths detects macOS, Windows, and Linux home-directory paths", () => {
  const hits = findLocalPaths(
    [
      `mac: ${["/Users", "alice", "project"].join("/")}`,
      `win: ${["C:", "Users", "alice", "project"].join("\\")}`,
      `linux: ${["/home", "alice", "project"].join("/")}`,
      "url: https://example.org/Users/nope",
    ].join("\n"),
  );
  assert.deepEqual(
    hits.map((h) => h.kind),
    ["macOS home", "Windows home", "Linux home"],
  );
});

test("parseDeclaredUvDeps parses EOF dependency-groups and ignores literal Z", () => {
  const toml = [
    "[project]",
    'dependencies = [',
    '  "pyyaml>=6.0.4",',
    "]",
    "",
    "[dependency-groups]",
    "dev = [",
    '  "zizmor>=1.0", # Z-check',
    '  "Zenodo>=1.0",',
    '  "pytest>=9.2.0",',
    "]",
  ].join("\n");
  const deps = parseDeclaredUvDeps(toml);
  assert.deepEqual(
    [...deps].sort(),
    ["pytest", "pyyaml", "zenodo", "zizmor"],
  );
});
