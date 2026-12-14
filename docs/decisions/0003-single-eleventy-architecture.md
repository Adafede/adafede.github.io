# 0003: Single Eleventy architecture and clean repository layout

Date: 2026-12-14 Status: Accepted (supersedes
[0002-dual-build-and-pdf-contract.md](0002-dual-build-and-pdf-contract.md))

## Context

The repository previously kept both the legacy Quarto HTML site
(`.forgejo/workflows/publish.yml`, 10 root `.qmd` stubs, and ~4,000 lines of
post-render Python/Lua scripts) and the Eleventy site side by side, while
storing source directories, static web-root files, caches, tool configs, and
four generated output trees directly at the repository root.

## Decision

1. **Retire the legacy Quarto HTML pipeline**: `.forgejo/workflows/publish.yml`
   now builds with `bun run build:all` and deploys `dist/` to Codeberg Pages,
   matching GitHub Pages.
2. **Scope Quarto strictly to PDFs**: `content/_quarto.yml` configures a
   `default` project with `output-dir: ../build/pdfs` for `cv/cv.qmd`,
   `cv/cv-academic.qmd`, and opted-in `posts/*.qmd`.
3. **Clean repository layout**:
   - `content/` holds all `.qmd` sources, entity YAML (`content/entities/`),
     Quarto CiTO extension (`content/_extensions/`), and PDF Lua filter
     (`content/_filters/`).
   - `static/` holds all static web-root files (`images/`, `logos/`,
     `.well-known/`, `robots.txt`, `llms.txt`, etc.).
   - `data/` holds committed datasets and caches (`expertise.json`,
     `geocache.json`, `world-land.json`).
   - `src/` holds pure source code only (`lib/`, `eleventy/`, `site/`,
     `styles/`), with zero generated files inside.
   - `scripts/` separates `build/` (content sync, assets, CSS, PDFs) from
     `checks/` (validators).
   - `tests/` separates `python/` (`pytest`) from `js/` (`node --test`).
   - `build/` and `dist/` are the only two generated output directories.

## Consequences

- Every published URL, HTML document, RDFa graph, feed, static endpoint, and PDF
  permalink (`/cv.pdf`, `/cv-academic.pdf`, `/posts/*.pdf`) remains unchanged.
- Root clutter drops from 55+ tracked entries to a small, self-documenting top
  level, and CI/local builds share one architecture across GitHub and Codeberg.
