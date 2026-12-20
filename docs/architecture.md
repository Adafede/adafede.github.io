# Architecture

Personal academic website (`https://adafede.github.io`), mirrored to Codeberg
Pages. Eleventy builds the HTML site, and Quarto renders PDFs only.

## Layout

- `content/` holds authored `.qmd` sources, single-record entity YAML under
  `content/entities/{authors,affiliations}/*.yml`, BibTeX bibliographies, and
  PDF styling (`content/cv/template.tex`, `content/cv/styles.lua`,
  `content/posts/latex-header.tex`, `content/_extensions/cito/`).
- `static/` holds static web-root assets (`.well-known/`, `images/`, `logos/`,
  `llm*.txt`, `robots.txt`, `humans.txt`, `_headers`, `site.webmanifest`).
- `data/` holds committed offline caches (`expertise.json`, `geocache.json`,
  `world-land.json`).
- `src/` holds HTML site source (`lib/`, `eleventy/`, `site/`, `styles/`).
- `scripts/` separates build orchestration (`scripts/build/`) from validators
  (`scripts/checks/`).
- `build/` and `dist/` are the only generated directories ignored by Git.

## Build Pipeline

`bun run build:all` runs three stages in order:

1. **PDFs** (`bun run render-pdfs`): `scripts/build/render-pdfs.mjs` renders
   `content/cv/cv.qmd`, `content/cv/cv-academic.qmd`, and any post carrying
   `format-links: [pdf]` via `content/_quarto.yml` into `build/pdfs/`, then
   stages them into `build/assets/`. Production workflows set `REQUIRE_PDFS=1`
   so a missing Quarto installation fails instead of silently skipping PDFs.
2. **Content sync** (`bun run sync:content`): normalizes `.qmd` and YAML sources
   into `build/content/`, optimizes screenshots, builds offline expertise and
   talk-map includes into `build/includes/`, caches and measures external
   artwork, and bundles `src/styles/main.css` into `build/styles.css`. PDFs run
   first so posts and the CV link to PDFs only when staged files exist.
3. **HTML site** (`bun run build:eleventy`): Eleventy writes `dist/` and
   `scripts/build/inline-css.mjs` prunes and inlines per-page CSS.

## External Identifiers

`orcid`, `qid`, and `ror` remain optional when an author, affiliation, or
article lacks a verified registry record. Present values are checked strictly by
`tests/python/test_entities.py` (syntax, ORCID ISO 7064 checksum, and uniqueness
across distinct authors). Query missing identifiers directly from
`content/entities/` and `content/articles/` instead of maintaining a manual
list.

## Offline Data Caches

Builds stay offline and deterministic using `data/expertise.json`,
`data/geocache.json`, and `data/world-land.json`. The weekly workflow
`.github/workflows/refresh-data.yml` runs `bun run refresh:data`, commits
changes to `main`, and calls `.github/workflows/publish.yml`. Offline CI and
pre-commit run `bun run check:geocache` to catch uncached talk locations.

## Quality Contract

- Accessibility target: WCAG 2 AAA on every page (`bun run check:contrast`,
  `bun run check:document`, and `bun run check:a11y`).
- Zero client JavaScript (`script-src 'none'`), system fonts only, and CSS
  following `prefers-color-scheme`.
- Same-tab external links (no `target` attribute); external links carry
  `rel="external"`.
- Semantic Web integrity: `bun run check:rdfa` validates CURIE syntax and
  `bun run check:rdfa-graph` parses the built HTML with `pyRdfa`.
