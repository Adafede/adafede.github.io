/**
 * Render *only* the PDFs the site actually wants, via Quarto.
 *
 * Quarto renders LaTeX-quality PDFs with the CiTO citation filters already
 * applied; this script scopes that work to just the documents that declare one,
 * so a `quarto render` does not need to walk every .qmd in the project. A
 * document opts in by carrying `format-links: [pdf]` (posts) or a `pdf` format
 * block (the CV).
 *
 * Mirrors `migrate_posts.py`'s `pdf_available()`, so the set of PDFs and the
 * set of `pdf:` links in the Eleventy HTML never disagree.
 *
 * Run: node scripts/site/render-pdfs.mjs                    (render the PDFs)
 *      node scripts/site/render-pdfs.mjs --dry-run          (list what would render)
 *      node scripts/site/render-pdfs.mjs --require-quarto   (fail if quarto missing)
 *
 * Quarto is optional for HTML-only dev unless `--require-quarto` or
 * `REQUIRE_PDFS=1` is set.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { parseFrontmatter } from "../../src/lib/frontmatter.mjs";
import { pruneSiteToPdfs } from "./prune-site.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const POSTS_DIR = join(ROOT, "posts");

/** A post opts in to a PDF via `format-links: [pdf]` (or `- pdf`). */
function pdfRequested(data) {
  const links = data["format-links"];
  if (!links) return false;
  const list = Array.isArray(links) ? links : [links];
  return list.some((item) => String(item).toLowerCase() === "pdf");
}

/** Collect the .qmd sources that should produce a PDF. */
function collectSources() {
  const sources = [];

  // CVs are separate files, not part of the posts/* glob.
  for (const file of ["cv.qmd", "cv-academic.qmd"]) {
    const cv = join(ROOT, file);
    if (existsSync(cv)) sources.push(cv);
  }

  if (existsSync(POSTS_DIR)) {
    for (const file of readdirSync(POSTS_DIR)
      .filter((f) => f.endsWith(".qmd"))
      .sort()) {
      const path = join(POSTS_DIR, file);
      const { data } = parseFrontmatter(readFileSync(path, "utf-8"));
      if (pdfRequested(data)) sources.push(path);
    }
  }

  return sources;
}

const dryRun = process.argv.includes("--dry-run");
const requireQuarto =
  process.argv.includes("--require-quarto") || process.env.REQUIRE_PDFS === "1";
const sources = collectSources();

if (!sources.length) {
  console.log("  no PDFs requested");
  process.exit(0);
}

console.log(`  renders PDF for ${sources.length} document(s):`);
for (const src of sources) console.log(`    - ${src.replace(ROOT + sep, "")}`);

if (dryRun) process.exit(0);

// Probe whether the quarto binary resolves on PATH. Mirrors the CI guard
// (`command -v quarto`); avoids a hard dependency on the `which` package.
const probe = spawnSync("quarto", ["--version"], {
  encoding: "utf-8",
  stdio: "ignore",
});
const quartoOnPath = probe.status === 0;

if (!quartoOnPath) {
  const msg =
    "quarto is not installed (no quarto on PATH). Install it to render PDFs.";
  if (requireQuarto) {
    console.error(`  ! ${msg}`);
    process.exit(1);
  }
  console.log(`  ! ${msg} Skipping.`);
  process.exit(0);
}

// Render every opted-in document in one Quarto invocation so the shared
// Lua filters (filters/*.lua) and the _quarto.yml defaults load once.
//
// Quarto still fires the project's `pre-render`/`post-render` hooks (which
// only do HTML-side work: CiTO/ROR/ORCID injection, RSS, a11y, website-spec
// hardening, and a *second* Pandoc-based PDF pass) once per input file.
// That HTML pipeline is the Eleventy site's job now, so signal it away with
// the PDF_ONLY sentinel — the hooks short-circuit to a one-line no-op,
// leaving this path to Quarto's LaTeX renderer alone.
const result = spawnSync(
  "uv",
  ["run", "quarto", "render", ...sources, "--to", "pdf"],
  {
    cwd: ROOT,
    encoding: "utf-8",
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, PDF_ONLY: "1" },
  },
);

if (result.error) {
  console.error(`  ! uv run quarto render --to pdf failed to start: ${result.error.message}`);
  process.exitCode = 1;
} else if (result.status !== 0) {
  console.error(`  ! uv run quarto render --to pdf failed (${result.status})`);
  process.exitCode = 1;
} else {
  const removed = pruneSiteToPdfs(join(ROOT, "_site"));
  console.log(
    `  + rendered ${sources.length} PDF(s) into _site/` +
      (removed ? ` (pruned ${removed} non-PDF item(s))` : ""),
  );
}
