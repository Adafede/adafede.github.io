import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  extractUsedSymbols,
  inlineSiteCss,
  pruneCss,
} from "../../scripts/build/inline-css.mjs";

test("extractUsedSymbols ignores prose words and comments", () => {
  const html =
    '<!doctype html><html><body><!-- hidden="true" class="ghost" -->' +
    '<p class="card">This prose mentions disabled hidden open title</p>' +
    '<a href="/x.html" data-tags="|a|">link</a></body></html>';
  const used = extractUsedSymbols(html);
  assert.equal(used.classes.has("card"), true);
  assert.equal(used.classes.has("ghost"), false);
  assert.equal(used.attrNames.has("hidden"), false);
  assert.equal(used.attrNames.has("disabled"), false);
  assert.equal(used.attrNames.has("open"), false);
  assert.equal(used.attrNames.has("title"), false);
  assert.equal(used.attrNames.has("data-tags"), true);
  assert.equal(used.attrPairs.has("data-tags=|a|"), true);
});

test("pruneCss preserves nested :not/:is/:has selectors without __unused__ leakage", () => {
  const css =
    ".card:not(.missing){color:red}" +
    ".card:is(.present,.missing){margin:0}" +
    ".card:has(> .missing){padding:0}" +
    ".unused-only{display:none}";
  const used = extractUsedSymbols('<div class="card present">ok</div>');
  const out = pruneCss(css, used, "", "test.html");
  assert.equal(out.includes("__unused__"), false);
  assert.match(out, /\.card:not\(\.missing\)/);
  assert.match(out, /\.card:is\(\.present,\.missing\)/);
  assert.match(out, /\.card:has\(>\.missing\)/);
  assert.equal(out.includes("unused-only"), false);
});

test("pruneCss preserves custom properties containing semicolons and checks extraCss", () => {
  const css =
    ':root{--icon:url("data:image/svg+xml;utf8,<svg></svg>");--unused:1px}' +
    "body{background:var(--icon)}";
  const used = extractUsedSymbols("<body></body>");
  const out = pruneCss(css, used, "", "test.html");
  assert.match(out, /--icon:url\(["']?data:image\/svg\+xml;utf8,<svg><\/svg>["']?\)/);
  assert.equal(out.includes("--unused"), false);
  assert.throws(
    () => pruneCss("body{color:black}", used, "p{color:var(--missing-var)}", "bad.html"),
    /unresolved custom property --missing-var/,
  );
  assert.throws(
    () =>
      pruneCss(
        "body{color:black}",
        used,
        "p{color:var(--missing-a);background:var(--missing-b)}",
        "bad.html",
      ),
    /unresolved custom properties --missing-a, --missing-b/,
  );
});

test("inlineSiteCss does not let fallback extraCss poison cache for sibling missing var", () => {
  const dir = mkdtempSync(join(tmpdir(), "inline-css-cache-"));
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "styles.css"), "body{color:#000}");
    const link = '<link rel="stylesheet" href="/styles.css">';
    writeFileSync(
      join(dir, "a.html"),
      `<!doctype html><html><head>${link}<style>p{color:var(--missing,red)}</style></head><body><p>ok</p></body></html>`,
    );
    writeFileSync(
      join(dir, "b.html"),
      `<!doctype html><html><head>${link}<style>p{color:var(--missing)}</style></head><body><p>bad</p></body></html>`,
    );
    assert.throws(() => inlineSiteCss(dir), /unresolved custom property --missing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inlineSiteCss handles zero rewritten pages without NaN or deleting styles.css", () => {
  const dir = mkdtempSync(join(tmpdir(), "inline-css-zero-"));
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "styles.css"), "body{color:#000}");
    writeFileSync(join(dir, "plain.html"), "<!doctype html><html><body>hi</body></html>");
    const result = inlineSiteCss(dir);
    assert.equal(result.rewritten, 0);
    assert.equal(Number.isNaN(result.averageBytes), false);
    assert.equal(readFileSync(join(dir, "styles.css"), "utf-8"), "body{color:#000}");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
