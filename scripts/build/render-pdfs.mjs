/**
 * Render only the PDFs the site declares via Quarto (`content/_quarto.yml`).
 *
 * A document opts in by carrying `format-links: [pdf]` (`content/posts/*.qmd`)
 * or a `pdf` format block (`content/cv/cv.qmd`, `content/cv/cv-academic.qmd`).
 * Rendered PDFs land under `build/pdfs/` and are staged into `build/assets/`
 * at the published URLs (`/cv.pdf`, `/cv-academic.pdf`, `/posts/<slug>.pdf`).
 *
 * Run: node scripts/build/render-pdfs.mjs                    (render PDFs)
 *      node scripts/build/render-pdfs.mjs --dry-run          (list targets)
 *      node scripts/build/render-pdfs.mjs --require-quarto   (fail if missing)
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { parseFrontmatter } from "../../src/lib/frontmatter.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONTENT_DIR = join(ROOT, "content");
const POSTS_DIR = join(CONTENT_DIR, "posts");
const PDF_DIR = join(ROOT, "build", "pdfs");
const ASSETS_DIR = join(ROOT, "build", "assets");

const CV_PDFS = ["cv.pdf", "cv-academic.pdf"];

/** True when frontmatter requests a PDF via `format-links: [pdf]`. */
function pdfRequested(data) {
  const links = data["format-links"];
  if (!links) return false;
  const list = Array.isArray(links) ? links : [links];
  return list.some((item) => String(item).toLowerCase() === "pdf");
}

/** Collect `.qmd` paths relative to `content/` that should produce a PDF. */
function collectSources() {
  const sources = [];

  for (const file of ["cv/cv.qmd", "cv/cv-academic.qmd"]) {
    if (existsSync(join(CONTENT_DIR, file))) sources.push(file);
  }

  if (existsSync(POSTS_DIR)) {
    for (const file of readdirSync(POSTS_DIR)
      .filter((f) => f.endsWith(".qmd"))
      .sort()) {
      const fullPath = join(POSTS_DIR, file);
      const { data } = parseFrontmatter(readFileSync(fullPath, "utf-8"));
      if (pdfRequested(data)) {
        sources.push(relative(CONTENT_DIR, fullPath).split(sep).join("/"));
      }
    }
  }

  return sources;
}

/**
 * Copy rendered PDFs from `pdfDir` into `assetsDir` at their published paths,
 * pruning stale post PDFs no longer present in `pdfDir/posts`.
 */
export function stagePdfs(pdfDir = PDF_DIR, assetsDir = ASSETS_DIR) {
  if (!existsSync(pdfDir)) return 0;
  mkdirSync(assetsDir, { recursive: true });
  let count = 0;

  for (const file of CV_PDFS) {
    const src = join(pdfDir, "cv", file);
    if (existsSync(src) && statSync(src).isFile()) {
      copyFileSync(src, join(assetsDir, file));
      count++;
    }
  }

  const postsSrc = join(pdfDir, "posts");
  const postsDest = join(assetsDir, "posts");
  if (existsSync(postsSrc)) {
    mkdirSync(postsDest, { recursive: true });
    const staged = new Set();
    for (const entry of readdirSync(postsSrc, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".pdf")) continue;
      copyFileSync(join(postsSrc, entry.name), join(postsDest, entry.name));
      staged.add(entry.name);
      count++;
    }
    for (const existing of readdirSync(postsDest, { withFileTypes: true })) {
      if (
        existing.isFile() &&
        existing.name.endsWith(".pdf") &&
        !staged.has(existing.name)
      ) {
        unlinkSync(join(postsDest, existing.name));
      }
    }
  }

  return count;
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const dryRun = process.argv.includes("--dry-run");
  const requireQuarto =
    process.argv.includes("--require-quarto") ||
    process.env.REQUIRE_PDFS === "1";
  const sources = collectSources();

  if (!sources.length) {
    console.log("  no PDFs requested");
    process.exit(0);
  }

  console.log(`  renders PDF for ${sources.length} document(s):`);
  for (const src of sources) console.log(`    - content/${src}`);

  if (dryRun) process.exit(0);

  const probe = spawnSync("quarto", ["--version"], {
    encoding: "utf-8",
    stdio: "ignore",
  });
  if (probe.status !== 0) {
    const msg =
      "quarto is not installed (no quarto on PATH). Install it to render PDFs.";
    if (requireQuarto) {
      console.error(`  ! ${msg}`);
      process.exit(1);
    }
    console.log(`  ! ${msg} Skipping.`);
    process.exit(0);
  }

  const pythonPath = [ROOT, process.env.PYTHONPATH]
    .filter(Boolean)
    .join(delimiter);

  const result = spawnSync(
    "uv",
    ["run", "quarto", "render", ...sources, "--to", "pdf"],
    {
      cwd: CONTENT_DIR,
      encoding: "utf-8",
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, PYTHONPATH: pythonPath },
    },
  );

  if (result.error) {
    console.error(
      `  ! uv run quarto render --to pdf failed to start: ${result.error.message}`,
    );
    process.exitCode = 1;
  } else if (result.status !== 0) {
    console.error(
      `  ! uv run quarto render --to pdf failed (${result.status})`,
    );
    process.exitCode = 1;
  } else {
    const staged = stagePdfs();
    console.log(
      `  + rendered and staged ${staged} PDF(s) into build/assets/`,
    );
  }
}
