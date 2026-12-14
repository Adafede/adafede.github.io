# 0002: Dual build pipelines and PDF rendering contract

Date: 2026-12-06 Status: Superseded by [ADR
0003](0003-single-eleventy-architecture.md)

## Context

Two build pipelines coexist in the repository:

1. **Eleventy primary site** (`bun run build:all` in
   `.github/workflows/publish.yml`): `render-pdfs.mjs` builds Quarto/LaTeX PDFs
   into `_site/`, `sync:content` migrates `.qmd` sources and assets into
   `src/content/` and `public/`, and `build:eleventy` writes the published HTML
   site to `_eleventy_site/`.
2. **Legacy Quarto site** (`uv run quarto render` in
   `.forgejo/workflows/publish.yml`): renders HTML and PDFs via
   `scripts/prerender.py` and `scripts/postrender.py` into `_site/`.

Meanwhile, `.github/workflows/site.yml` verifies the site without installing TeX
Live or Quarto, whereas `.github/workflows/publish.yml` installs both to build
deployable PDFs. Previously, `scripts/site/render-pdfs.mjs` exited `0` even in
CI when `quarto` was missing.

## Decision

1. Keep both pipelines functional and bug-free until a maintainer explicitly
   decides to retire the legacy Codeberg/Quarto HTML build (tracked in
   [docs/questions.md](../questions.md), `H-02`).
2. Make `scripts/site/render-pdfs.mjs` accept `--require-quarto` (or
   `REQUIRE_PDFS=1`): when set, a missing `quarto` binary fails with a non-zero
   exit code; when unset, local HTML development and non-TeX CI checks
   (`site.yml`) skip PDF generation explicitly. `.github/workflows/publish.yml`
   sets `REQUIRE_PDFS=1` so production deployments fail if PDFs can't render.

## Consequences

- Production GitHub Pages deployments can't silently ship without CV and post
  PDFs.
- Fast local HTML iteration and `site.yml` validation continue to work without a
  full TeX Live installation.

## Alternatives rejected

- **Deleting `.forgejo/workflows/publish.yml` and
  `scripts/{prerender,postrender}.py` unilaterally**: rejected because
  `README.md` documents the side-by-side Codeberg comparison as intentional
  until retired by the owner.
- **Unconditionally failing on `CI=1` in `render-pdfs.mjs`**: rejected unless
  `site.yml` also installs TeX Live + Quarto, which would add several minutes to
  every PR check.
