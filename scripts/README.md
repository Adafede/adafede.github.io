# Scripts Directory

Build, migration, validation, and legacy Quarto processing scripts.

## Overview

The repository contains two script trees:

- **`scripts/site/`**: active Eleventy build, content migration, asset
  optimisation, PDF orchestration, and static validators.
- **`scripts/{infrastructure,services,utilities}/`**,
  **`scripts/prerender.py`**, and **`scripts/postrender.py`**: legacy Quarto
  HTML pipeline kept for `.forgejo/workflows/publish.yml`. When
  `render-pdfs.mjs` builds PDFs for Eleventy, it sets `PDF_ONLY=1` so pre- and
  post-render HTML steps short-circuit.

## Directory Structure

```text
scripts/
├── site/                    # Active Eleventy content pipeline and validators
│   ├── _frontmatter.py      # Shared YAML frontmatter and DOI helpers
│   ├── academic_cv.py       # Publication/talk formatting for cv-academic.qmd
│   ├── artwork-size.mjs     # Artwork image dimension probing
│   ├── build_expertise.py   # Wikidata expertise SVG circle chart generator
│   ├── build_talkmap.py     # Self-contained SVG talk map generator
│   ├── check-*.mjs          # Static HTML/link/RDFa/contrast/doc/endpoint validators
│   ├── check_rdfa_graph.py  # pyRdfa RDFa graph validator
│   ├── clean.mjs            # Build directory cleaner
│   ├── fetch-artwork.mjs    # Artwork caching and sizing
│   ├── html.mjs             # Shared HTML tokenization and text helpers
│   ├── inline-css.mjs       # Critical CSS extractor via LightningCSS
│   ├── migrate_posts.py     # Quarto .qmd -> src/content/ Markdown/JSON converter
│   ├── minify-css.mjs       # Global CSS minifier
│   ├── optimize_artwork.py  # WebP responsive thumbnail generator
│   ├── optimize_images.py   # Screenshot WebP conversion and dimension rewriting
│   ├── prune-site.mjs       # Prune _site/ back to rendered PDFs
│   ├── render-pdfs.mjs      # Quarto --to pdf wrapper
│   └── stage-public.mjs     # Static asset staging into public/
├── infrastructure/          # Legacy Quarto I/O, logging, XML, and YAML wrappers
├── services/                # Legacy Quarto Author, CiTO, Metadata, PDF, and ROR services
├── utilities/               # Legacy Quarto HTML/RSS/JSON/accessibility post-processors
├── prerender.py             # Legacy Quarto pre-render hook
├── postrender.py            # Legacy Quarto post-render hook
├── config.py                # Legacy Quarto configuration constants
└── url_utils.py             # Shared hostname and URL validation helpers
```

## Quick Start

Run the Eleventy content sync:

```sh
uv run python scripts/site/migrate_posts.py
```

Run the script test suite:

```sh
uv run pytest -q
```

Example programmatic usage from the repository root:

```python
from pathlib import Path
from scripts.infrastructure import FileSystem, HtmlProcessor
from scripts.services import CitoService

fs = FileSystem(Path("."))
cito = CitoService(fs, HtmlProcessor())
posts = fs.find_posts("posts")
citations = cito.parse_citations_from_qmd(posts[0])
```
