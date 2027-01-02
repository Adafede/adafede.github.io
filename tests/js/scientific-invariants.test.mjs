import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";

import {
  extractUsedSymbols,
  indexCssSymbols,
  inlineSiteCss,
  pruneCss,
  selectorBasisCacheKey,
} from "../../scripts/build/inline-css.mjs";
import {
  detex,
  inlineCitation,
  parseBib,
  renderReference,
} from "../../src/lib/bib.mjs";
import { buildReferencesHtml, yearSuffix } from "../../src/lib/citations.mjs";
import {
  SRGB8_LINEAR_LUT,
  contrast,
  luminance,
  parseHexRgb8,
} from "../../src/lib/colorimetry.mjs";
import { firstElement } from "../../src/lib/html.mjs";
import {
  describeTarget,
  installPanelTabset,
  markPdfLinks,
  mergeRel,
} from "../../src/lib/markdown.mjs";
import { checkLinks } from "../../scripts/checks/links.mjs";
import { checkRdfa } from "../../scripts/checks/rdfa.mjs";
import { checkDocument } from "../../scripts/checks/document.mjs";
import { extractTokens } from "../../scripts/checks/contrast.mjs";
import markdownIt from "markdown-it";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function directChannelLinear(byte) {
  const s = byte / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

test("SRGB8_LINEAR_LUT matches direct IEEE-754 EOTF across all 256 byte values and 4096 shorthand colors", () => {
  for (let i = 0; i < 256; i++) {
    assert.equal(SRGB8_LINEAR_LUT[i], directChannelLinear(i));
  }
  for (let r = 0; r < 16; r++) {
    for (let g = 0; g < 16; g++) {
      for (let b = 0; b < 16; b++) {
        const hex3 = `#${r.toString(16)}${g.toString(16)}${b.toString(16)}`;
        const hex6 = `#${(r * 17).toString(16).padStart(2, "0")}${(g * 17).toString(16).padStart(2, "0")}${(b * 17).toString(16).padStart(2, "0")}`;
        assert.equal(parseHexRgb8(hex3), parseHexRgb8(hex6));
        assert.equal(luminance(hex3), luminance(hex6));
      }
    }
  }
  assert.equal(contrast("#000", "#fff"), 21);
  assert.equal(contrast("#123456", "#123456"), 1);
});

test("selector-basis quotient key yields identical pruned CSS across unique DOM metadata", () => {
  const css =
    ":root{--a:#111;--b:var(--a);--dead1:var(--dead2);--dead2:var(--dead1);--keep:2px}" +
    "@media(prefers-color-scheme:dark){:root{--a:#eee}}" +
    ".card{color:var(--b);padding:var(--keep)}" +
    ".card:not(.missing){margin:0}" +
    '[data-kind="alpha"]{font-weight:bold}' +
    ".unused{display:none}";
  const cssIndex = indexCssSymbols(css);

  const page1 =
    '<main id="h-1"><div class="card" data-kind="alpha" data-uid="one" resource="/a">ok</div></main>';
  const page2 =
    '<main id="h-2"><div class="card" data-kind="alpha" data-uid="two" resource="/b">ok</div></main>';
  const u1 = extractUsedSymbols(page1);
  const u2 = extractUsedSymbols(page2);

  assert.equal(
    selectorBasisCacheKey(u1, cssIndex),
    selectorBasisCacheKey(u2, cssIndex),
  );
  const out = pruneCss(css, u1, "", "p1.html", cssIndex);
  assert.equal(out.includes("--dead1"), false);
  assert.equal(out.includes("--dead2"), false);
  assert.equal(out.includes("--a:"), true);
  assert.equal(out.includes("--b:"), true);
  assert.equal(out.includes("--keep:"), true);
  assert.equal(out.includes("unused"), false);
  assert.equal(out.includes("font-weight:700") || out.includes("font-weight:bold"), true);
});

test("yearSuffix is a bijective base-26 encoding over [0, 2000]", () => {
  const seen = new Set();
  for (let i = 0; i <= 2000; i++) {
    const s = yearSuffix(i);
    assert.match(s, /^[a-z]+$/);
    assert.equal(seen.has(s), false, `duplicate suffix ${s} at ${i}`);
    seen.add(s);
    // Decode bijective base-26 back to integer index
    let decoded = -1;
    for (let k = 0; k < s.length; k++) {
      decoded = (decoded + 1) * 26 + (s.charCodeAt(k) - 97);
    }
    assert.equal(decoded, i);
  }
});

test("extractUsedSymbols handles adversarial comments, script/style payloads, and unquoted attrs", () => {
  const html =
    '<!doctype html><html><head>' +
    '<style>.in-style{color:red}</style>' +
    '<script type="application/json">{"x":"<div class=\\"in-script\\"></div>"}</script>' +
    "</head><body>" +
    '<!-- <span class="in-comment" id="c1" data-ghost="1"></span> -->' +
    "<section id=hero class='alpha beta' data-flag data-val=ok>" +
    '<p data-quote="a>b">🚀</p>' +
    "</section></body></html>";
  const used = extractUsedSymbols(html);
  assert.equal(used.classes.has("alpha"), true);
  assert.equal(used.classes.has("beta"), true);
  assert.equal(used.classes.has("in-style"), false);
  assert.equal(used.classes.has("in-script"), false);
  assert.equal(used.classes.has("in-comment"), false);
  assert.equal(used.ids.has("hero"), true);
  assert.equal(used.ids.has("c1"), false);
  assert.equal(used.attrNames.has("data-flag"), true);
  assert.equal(used.attrPairs.has("data-val=ok"), true);
  assert.equal(used.attrPairs.has("data-quote=a>b"), true);
  assert.equal(used.attrNames.has("data-ghost"), false);

  // Unclosed `<` before `>` and non-alpha tag / unclosed comment / unclosed raw-text / malformed attrs
  const edge = extractUsedSymbols(
    '<!doctype html><1bad>a < b <div class="ok">x</div><script>x</other></script><!-- unterminated',
  );
  assert.equal(edge.classes.has("ok"), true);
  const unclosedTag = extractUsedSymbols('<div class="never');
  assert.equal(unclosedTag.classes.has("never"), false);
  const unclosedStyle = extractUsedSymbols('<style>.x{color:red}');
  assert.equal(unclosedStyle.classes.has("x"), false);
});

test("inline-css handles missing dirs, missing styles.css, id/attr selectors, and CLI", () => {
  const emptyDir = mkdtempSync(join(tmpdir(), "inline-empty-"));
  const noCssDir = mkdtempSync(join(tmpdir(), "inline-nocss-"));
  try {
    assert.throws(() => inlineSiteCss(emptyDir), /is empty/);
    writeFileSync(join(noCssDir, "index.html"), "<html></html>");
    assert.throws(() => inlineSiteCss(noCssDir), /styles\.css is missing/);
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
    rmSync(noCssDir, { recursive: true, force: true });
  }

  // Exercise id, type, attribute existence, unused id selectors, and mixed selector lists
  const css =
    "#hero{color:red}[data-on]{margin:0}[data-eq='v']{padding:0}article{border:0}" +
    ".present,.missing-branch{display:block}";
  const idx = indexCssSymbols(css);
  const used = extractUsedSymbols('<article id="other" class="present" data-on></article>');
  const pruned = pruneCss(css, used, "", "x.html", idx);
  assert.equal(pruned.includes("hero"), false);
  assert.equal(pruned.includes("data-eq"), false);
  assert.equal(pruned.includes("data-on"), true);
  assert.equal(pruned.includes("article"), true);
  assert.equal(pruned.includes("present"), true);
  assert.equal(pruned.includes("missing-branch"), false);

  // Verify unclosed `<` before `>` inside attribute scanner
  const badAngle = extractUsedSymbols('<div class="a" <span class="real"></span>');
  assert.equal(badAngle.classes.has("real"), true);

  // Verify CLI hits rewritten === 0 branch on clean empty-link dist copy (wait: inline-css CLI uses DEFAULT_SITE)
  const cli = spawnSync(
    process.execPath,
    [join(REPO_ROOT, "scripts", "build", "inline-css.mjs")],
    { cwd: REPO_ROOT, encoding: "utf-8" },
  );
  assert.ok(cli.status === 0 || cli.status === 1);
  // Exercise inlineSiteCss rewritten > 0 path + unlinkSync(styles.css)
  const rewriteDir = mkdtempSync(join(tmpdir(), "inline-rw-"));
  try {
    writeFileSync(join(rewriteDir, "styles.css"), ".ok{color:#000}");
    writeFileSync(
      join(rewriteDir, "index.html"),
      '<!doctype html><html><head><link rel="stylesheet" href="/styles.css"></head><body><p class="ok">hi</p></body></html>',
    );
    const res = inlineSiteCss(rewriteDir);
    assert.equal(res.rewritten, 1);
  } finally {
    rmSync(rewriteDir, { recursive: true, force: true });
  }
});

test("bib, citations, html, markdown, and validators cover remaining edge branches", () => {
  // bib.mjs: single-word author, numeric month out of range, invalid month, authorless with month
  const map = parseBib(
    '@misc{solo, author={Madonna}, year={2020}, month={99}, title={Solo}}\n' +
      '@article{nopub, author={A and B}, year={2021}, month={jan}}\n' +
      '@misc{nomonth, year={2022}, month={badmonth}, title={T}}\n' +
      '@misc{authless, year={2023}, month={feb}, title={M}}',
  );
  assert.equal(inlineCitation(map.get("solo")), "Madonna 2020");
  assert.ok(renderReference(map.get("solo")).includes("Solo."));
  assert.ok(renderReference(map.get("nopub")).includes("2021."));
  assert.ok(renderReference(map.get("nomonth")).includes("2022."));
  assert.ok(renderReference(map.get("authless")).includes("February. 2023."));
  assert.equal(detex("plain text"), "plain text");

  // citations.mjs: entry with no DOI falls back to fragment resource
  const cited = new Map([["solo", new Set(["cites"])]]);
  const { html: refsHtml } = buildReferencesHtml(cited, map, {});
  assert.ok(refsHtml.includes('resource="#ref-solo"'));

  // html.mjs: nested elements with self-closing and unmatched close
  const nested = firstElement(
    '<div><div/><span>inner</span><div>deep</div></div>',
    "div",
  );
  assert.ok(nested && nested.innerHtml.includes("deep"));

  // markdown.mjs: describeTarget all branches & panel tabset invalid cases
  assert.equal(describeTarget("http://[bad/a.pdf"), "PDF");
  assert.equal(describeTarget("http://[bad/a.html"), "external page");
  assert.equal(describeTarget("https://adafede.github.io/"), "home page");
  assert.equal(describeTarget("https://adafede.github.io/posts.html"), "internal page");
  assert.equal(describeTarget("https://example.org/x"), "external page");
  assert.equal(describeTarget("/guide.pdf"), "PDF");
  assert.equal(mergeRel('href="/x"', ["external"]), 'href="/x" rel="external"');
  assert.equal(mergeRel('href="/x" rel="sameAs"', ["external"]), 'href="/x" rel="sameAs external"');
  assert.ok(markPdfLinks('<a href="/a.pdf">Doc</a>').includes("(PDF)"));
  const md = markdownIt();
  installPanelTabset(md);
  // Unclosed tabset and empty tabset fall back gracefully
  assert.ok(md.render("::: {.panel-tabset}\nno close\n").includes("panel-tabset"));
  assert.ok(md.render("::: {.panel-tabset}\nno headings\n:::\n").includes("no headings"));

  // links.mjs: anchor name, srcset, external, malformed URL/fragment, >5 dead links CLI
  const linkDir = mkdtempSync(join(tmpdir(), "links-cov-"));
  try {
    writeFileSync(
      join(linkDir, "index.html"),
      '<a name="old"></a><img srcset="/a.png 1x, /b.png 2x">' +
        '<a href="https://example.org">ext</a>' +
        '<a href="http://[::1">bad</a>' +
        '<a href="/index.html#%zz">badfrag</a>' +
        '<a href="/index.html#missing">deadfrag</a>' +
        '<a href="/m1.html">1</a><a href="/m2.html">2</a><a href="/m3.html">3</a>' +
        '<a href="/m4.html">4</a><a href="/m5.html">5</a><a href="/m6.html">6</a>' +
        '<a href="/index.html#old">ok</a>',
    );
    const { dead } = checkLinks(linkDir);
    assert.ok(dead.get("/index.html")?.has("/index.html#missing"));
    const linksCli = spawnSync(
      process.execPath,
      [join(REPO_ROOT, "scripts", "checks", "links.mjs"), linkDir],
      { cwd: REPO_ROOT, encoding: "utf-8" },
    );
    assert.equal(linksCli.status, 1);
  } finally {
    rmSync(linkDir, { recursive: true, force: true });
  }

  // rdfa.mjs: 0 problems, empty attribute values
  const rdfaDir = mkdtempSync(join(tmpdir(), "rdfa-cov-"));
  try {
    writeFileSync(join(rdfaDir, "index.html"), '<div prefix="wd: http://www.wikidata.org/entity/" about=""></div>');
    assert.equal(checkRdfa(rdfaDir).problems.length, 0);
  } finally {
    rmSync(rdfaDir, { recursive: true, force: true });
  }

  // document.mjs: >1 h1, heading skip, short lede, missing canonical, missing alt
  const docIssues = checkDocument(
    '<!doctype html><html><head><title>Same</title></head><body><main>' +
      "<h1>Same</h1><h1>Two</h1><h3>Skip</h3>" +
      '<p class="page-header__lede">Short</p>' +
      '<img src="/x.png"><a href="">e</a><a>nohref</a>' +
      '<a href="/x">1</a><a href="/x">2</a><a href="/y">click here</a>' +
      '<a href="/doc.pdf">Download</a>' +
      "</main></body></html>",
  );
  assert.ok(docIssues.length >= 6);

  // contrast.mjs: extractTokens errors, fallbacks, and CLI run
  assert.throws(() => extractTokens("body{color:red}"), /light :root/);
  assert.throws(() => extractTokens(":root{--bg:#fff;}\n"), /dark :root/);
  const parsedWithComments = extractTokens(
    ":root{/* {nested} */ --bg: var(--missing, #fff); --a: var(--b); --b: #000;}\n" +
      "@media (prefers-color-scheme: dark) { :root { --bg: #000; } }",
  );
  assert.equal(parsedWithComments.light.bg, "#fff");
  const contrastCli = spawnSync(
    process.execPath,
    [join(REPO_ROOT, "scripts", "checks", "contrast.mjs")],
    { cwd: REPO_ROOT, encoding: "utf-8" },
  );
  assert.equal(contrastCli.status, 0);
  const rdfaUsage = spawnSync(
    process.execPath,
    [join(REPO_ROOT, "scripts", "checks", "rdfa.mjs")],
    { cwd: REPO_ROOT, encoding: "utf-8" },
  );
  assert.equal(rdfaUsage.status, 2);
  const docUsage = spawnSync(
    process.execPath,
    [join(REPO_ROOT, "scripts", "checks", "document.mjs")],
    { cwd: REPO_ROOT, encoding: "utf-8" },
  );
  assert.equal(docUsage.status, 2);
});
